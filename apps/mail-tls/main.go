// TLS for the assistant's mailbox, run in the page: the device talks to the
// mail server itself, and the app's server only passes on what it cannot read.
// This is Go's own TLS; build it with scripts/build-mail-tls.mjs.
package main

import (
	"crypto/tls"
	"crypto/x509"
	"io"
	"net"
	"sync"
	"syscall/js"
	"time"

	// Browsers do not hand out their trusted authorities: Mozilla's list.
	_ "golang.org/x/crypto/x509roots/fallback"
)

// wire is the encrypted side: bytes from and to the page's connection.
type wire struct {
	send   js.Value
	lock   sync.Mutex
	news   *sync.Cond
	buffer []byte
	ended  bool
}

func (w *wire) Read(into []byte) (int, error) {
	w.lock.Lock()
	defer w.lock.Unlock()
	for len(w.buffer) == 0 {
		if w.ended {
			return 0, io.EOF
		}
		w.news.Wait()
	}
	count := copy(into, w.buffer)
	w.buffer = w.buffer[count:]
	return count, nil
}

func (w *wire) Write(from []byte) (int, error) {
	w.lock.Lock()
	ended := w.ended
	w.lock.Unlock()
	if ended {
		return 0, io.ErrClosedPipe
	}
	w.send.Invoke(bytesOut(from))
	return len(from), nil
}

func (w *wire) receive(data []byte) {
	w.lock.Lock()
	w.buffer = append(w.buffer, data...)
	w.lock.Unlock()
	w.news.Broadcast()
}

func (w *wire) Close() error {
	w.lock.Lock()
	w.ended = true
	w.lock.Unlock()
	w.news.Broadcast()
	return nil
}

type address struct{}

func (address) Network() string { return "page" }
func (address) String() string  { return "page" }

// Time limits are the caller's (mail-client.ts).
func (*wire) LocalAddr() net.Addr              { return address{} }
func (*wire) RemoteAddr() net.Addr             { return address{} }
func (*wire) SetDeadline(time.Time) error      { return nil }
func (*wire) SetReadDeadline(time.Time) error  { return nil }
func (*wire) SetWriteDeadline(time.Time) error { return nil }

func bytesOut(data []byte) js.Value {
	out := js.Global().Get("Uint8Array").New(len(data))
	js.CopyBytesToJS(out, data)
	return out
}

func bytesIn(value js.Value) []byte {
	data := make([]byte, value.Length())
	js.CopyBytesToGo(data, value)
	return data
}

// promise runs work beside the page, which must never wait for it.
func promise(work func() (any, error)) any {
	run := js.FuncOf(func(_ js.Value, args []js.Value) any {
		resolve, reject := args[0], args[1]
		go func() {
			result, err := work()
			if err != nil {
				reject.Invoke(js.Global().Get("Error").New(err.Error()))
				return
			}
			resolve.Invoke(result)
		}()
		return nil
	})
	defer run.Release()
	return js.Global().Get("Promise").New(run)
}

// open(host, send, authority?) starts TLS to host. The certificate has to be
// valid for it; authority (PEM) replaces the trusted ones, for tests.
func open(_ js.Value, args []js.Value) any {
	w := &wire{send: args[1]}
	w.news = sync.NewCond(&w.lock)
	config := &tls.Config{ServerName: args[0].String(), MinVersion: tls.VersionTLS12}
	if len(args) > 2 && args[2].Type() == js.TypeString {
		config.RootCAs = x509.NewCertPool()
		config.RootCAs.AppendCertsFromPEM([]byte(args[2].String()))
	}
	conn := tls.Client(w, config)
	call := func(work func(args []js.Value) any) js.Func {
		return js.FuncOf(func(_ js.Value, args []js.Value) any { return work(args) })
	}
	return map[string]any{
		"handshake": call(func([]js.Value) any {
			return promise(func() (any, error) { return nil, conn.Handshake() })
		}),
		// The next bytes, or null at the end.
		"read": call(func([]js.Value) any {
			return promise(func() (any, error) {
				data := make([]byte, 16_384)
				count, err := conn.Read(data)
				if count > 0 {
					return bytesOut(data[:count]), nil
				}
				if err == io.EOF {
					return nil, nil
				}
				return nil, err
			})
		}),
		"write": call(func(args []js.Value) any {
			data := bytesIn(args[0])
			return promise(func() (any, error) {
				_, err := conn.Write(data)
				return nil, err
			})
		}),
		"receive": call(func(args []js.Value) any {
			w.receive(bytesIn(args[0]))
			return nil
		}),
		"end": call(func([]js.Value) any {
			w.Close()
			return nil
		}),
	}
}

func main() {
	js.Global().Set("backOnTrackTls", js.FuncOf(open))
	select {}
}
