package app.backontrack;

import java.net.InetAddress;
import java.net.URL;

/** Run by tests/android-reminder.test.ts. */
public final class WebPagesTest {
    public static void main(String[] none) throws Exception {
        for (String url : new String[] {"https://example.org/a?b=c", "https://example.org:443/"})
            check(WebPages.allowed(new URL(url)), url);
        for (String url : new String[] {"http://example.org/", "https://example.org:8443/",
                "https://user@example.org/", "https://192.168.1.1/", "https://[::1]/",
                "https://localhost/", "https://router.local/", "https://nas.lan./",
                "https://fritz/", "file:///data/data/app.backontrack/"})
            check(!WebPages.allowed(new URL(url)), url);
        for (String ip : new String[] {"1.1.1.1", "100.128.0.1", "2606:4700::1111"})
            check(WebPages.isPublic(InetAddress.getByName(ip)), ip);
        for (String ip : new String[] {"127.0.0.1", "10.0.0.1", "172.16.0.1", "192.168.0.1",
                "169.254.1.1", "100.64.0.1", "0.0.0.0", "0.1.2.3", "224.0.0.1", "255.255.255.255",
                "::1", "::", "fe80::1", "fd00::1", "::ffff:192.168.0.1"})
            check(!WebPages.isPublic(InetAddress.getByName(ip)), ip);
        check(WebPages.limit("text/html; charset=utf-8") == 1_500_000, "page");
        check(WebPages.limit("application/pdf") == 15 * 1024 * 1024, "file");
        check(WebPages.limit("video/mp4") == 0, "video");
        try {
            WebPages.download("https://localhost/", 1_000, "", "");
            throw new AssertionError("localhost");
        } catch (java.io.IOException refused) {
            System.out.println("ok");
        }
    }

    private static void check(boolean right, String what) {
        if (!right) throw new AssertionError(what);
    }
}
