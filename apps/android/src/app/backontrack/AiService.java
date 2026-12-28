package app.backontrack;

import android.util.Base64;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Arrays;
import java.util.Iterator;
import java.util.List;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * Sends a question from the phone straight to the AI service and hands the
 * answer on in pieces while it is written. Nothing is stored or logged.
 */
final class AiService implements Runnable {
    /** The only services it talks to, as AI_HOSTS in ai-connection.ts. */
    static final List<String> HOSTS = Arrays.asList("ki-toolbox.scc.kit.edu");

    interface Reader {
        void part(JSONObject part);
    }

    private final JSONObject request;
    private final Reader reader;
    private volatile HttpURLConnection connection;
    private volatile boolean stopped;

    AiService(JSONObject request, Reader reader) {
        this.request = request;
        this.reader = reader;
    }

    static boolean allowed(URL url) {
        return "https".equals(url.getProtocol()) && url.getUserInfo() == null
                && url.getPort() == -1 && HOSTS.contains(url.getHost());
    }

    void stop() {
        stopped = true;
        HttpURLConnection open = connection;
        // Closing waits for the network, which the page's thread must not.
        if (open != null) new Thread(open::disconnect).start();
    }

    @Override
    public void run() {
        try {
            send();
        } catch (IOException | JSONException | RuntimeException failure) {
            String reason = failure.getMessage();
            try {
                if (!stopped) reader.part(new JSONObject().put("error",
                        reason == null ? failure.getClass().getSimpleName() : reason));
            } catch (JSONException impossible) {
                // A text can always be put.
            }
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private void send() throws IOException, JSONException {
        URL url = new URL(request.getString("url"));
        if (!allowed(url)) throw new IOException("Not a known AI service.");
        if (stopped) return;
        connection = (HttpURLConnection) url.openConnection();
        connection.setInstanceFollowRedirects(false);
        connection.setUseCaches(false);
        connection.setConnectTimeout(30_000);
        // The page has its own, shorter limits and stops the request.
        connection.setReadTimeout(600_000);
        JSONObject headers = request.getJSONObject("headers");
        for (Iterator<String> names = headers.keys(); names.hasNext(); ) {
            String name = names.next();
            connection.setRequestProperty(name, headers.getString(name));
        }
        // Packed answers would arrive late and all at once.
        connection.setRequestProperty("Accept-Encoding", "identity");
        connection.setRequestMethod("POST".equals(request.getString("method")) ? "POST" : "GET");
        if (request.has("body")) {
            byte[] body = Base64.decode(request.getString("body"), Base64.DEFAULT);
            connection.setDoOutput(true);
            connection.setFixedLengthStreamingMode(body.length);
            try (OutputStream out = connection.getOutputStream()) {
                out.write(body);
            }
        }
        int status = connection.getResponseCode();
        if (status >= 300 && status < 400) throw new IOException("The service sent a redirect.");
        String type = connection.getContentType();
        reader.part(new JSONObject().put("status", status).put("type", type == null ? "" : type));
        InputStream in = status >= 400 ? connection.getErrorStream() : connection.getInputStream();
        if (in != null) {
            byte[] part = new byte[16_384];
            for (int n; !stopped && (n = in.read(part)) > 0; )
                reader.part(new JSONObject().put("data",
                        Base64.encodeToString(part, 0, n, Base64.NO_WRAP)));
        }
        if (!stopped) reader.part(new JSONObject().put("end", true));
    }
}
