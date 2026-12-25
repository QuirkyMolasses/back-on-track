package app.backontrack;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.URL;
import java.util.Locale;

/**
 * Downloads public web pages and files for the assistant, without cookies or
 * logins. The page asks for it, see packages/domain/src/web-reader.ts. Nothing
 * on the phone or in its network can be reached: only https and only public
 * addresses, checked again after every redirect.
 */
final class WebPages {
    /** As in web-search.ts and web-links.ts. */
    private static final int PAGE = 1_500_000, FILE = 15 * 1024 * 1024;

    static final class Reply {
        String url, type = "";
        int status;
        boolean cut;
        byte[] bytes = new byte[0];
    }

    /** A public https address by its name; the same rule as in web-search.ts. */
    static boolean allowed(URL url) {
        String host = url.getHost().toLowerCase(Locale.ROOT);
        while (host.endsWith(".")) host = host.substring(0, host.length() - 1);
        return "https".equals(url.getProtocol()) && url.getUserInfo() == null
                && (url.getPort() == -1 || url.getPort() == 443)
                && host.contains(".") && !host.startsWith("[")
                && !host.matches("[\\d.]+")
                && !host.matches("(.*\\.)?(localhost|local|internal|lan|home|arpa)");
    }

    /** An address of the internet, not of the phone or the network it is in. */
    static boolean isPublic(InetAddress address) {
        if (address.isAnyLocalAddress() || address.isLoopbackAddress()
                || address.isLinkLocalAddress() || address.isSiteLocalAddress()
                || address.isMulticastAddress()) return false;
        byte[] bytes = address.getAddress();
        int first = bytes[0] & 0xff, second = bytes[1] & 0xff;
        // Shared (100.64/10), "this" network (0/8), reserved (240/4).
        if (bytes.length == 4) return !(first == 100 && (second & 0xc0) == 64)
                && first != 0 && first < 240;
        return (first & 0xfe) != 0xfc; // Unique local (fc00::/7).
    }

    static Reply download(String address, int timeout, String agent, String languages)
            throws IOException {
        long end = System.nanoTime() + timeout * 1_000_000L;
        URL url = new URL(address);
        for (int hop = 0; hop < 8; hop++) {
            if (!allowed(url)) throw new IOException("Not a public HTTPS address.");
            for (InetAddress target : InetAddress.getAllByName(url.getHost()))
                if (!isPublic(target)) throw new IOException("Not a public HTTPS address.");
            HttpURLConnection connection = (HttpURLConnection) url.openConnection();
            try {
                connection.setInstanceFollowRedirects(false);
                connection.setUseCaches(false);
                connection.setConnectTimeout(left(end));
                connection.setReadTimeout(left(end));
                connection.setRequestProperty("User-Agent", agent);
                connection.setRequestProperty("Accept-Language", languages);
                connection.setRequestProperty("Accept",
                        "text/html,application/xhtml+xml,application/pdf,*/*;q=0.8");
                int status = connection.getResponseCode();
                String next = connection.getHeaderField("Location");
                if (status >= 300 && status < 400 && next != null) {
                    url = new URL(url, next);
                    continue;
                }
                Reply reply = new Reply();
                reply.url = url.toString();
                reply.status = status;
                String type = connection.getContentType();
                if (type != null) reply.type = type;
                int limit = status >= 200 && status < 300 ? limit(reply.type) : 0;
                if (limit > 0) read(connection.getInputStream(), limit, end, reply);
                return reply;
            } finally {
                connection.disconnect();
            }
        }
        throw new IOException("The link leads in circles.");
    }

    /** Bytes worth loading; the page decides what it does with them. */
    static int limit(String type) {
        String name = type.split(";", 2)[0].trim().toLowerCase(Locale.ROOT);
        if (name.equals("text/html") || name.equals("text/plain")
                || name.startsWith("application/xhtml")) return PAGE;
        return name.isEmpty() || name.equals("application/pdf")
                || name.equals("application/octet-stream")
                || name.endsWith("wordprocessingml.document") ? FILE : 0;
    }

    private static void read(InputStream in, int limit, long end, Reply reply)
            throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] part = new byte[16_384];
        for (int n; (n = in.read(part)) > 0; ) {
            if (out.size() + n > limit) {
                out.write(part, 0, limit - out.size());
                reply.cut = true;
                break;
            }
            out.write(part, 0, n);
            left(end);
        }
        reply.bytes = out.toByteArray();
    }

    /** Milliseconds until the whole download has to be over. */
    private static int left(long end) throws IOException {
        long left = (end - System.nanoTime()) / 1_000_000;
        if (left <= 0) throw new IOException("The site took too long to answer.");
        return (int) left;
    }
}
