package dev.nexus.remote;

import java.net.URI;
import java.util.Locale;

/**
 * Strict URL boundary for the Android remote dashboard.
 * The host must be a named Tailscale HTTPS endpoint, not a lookalike domain.
 */
final class RemoteUrlPolicy {
    private RemoteUrlPolicy() {}

    static boolean isAllowed(String value) {
        try {
            URI url = new URI(value);
            String host = url.getHost();
            return "https".equalsIgnoreCase(url.getScheme())
                && host != null
                && host.toLowerCase(Locale.ROOT).endsWith(".ts.net")
                && host.length() > ".ts.net".length()
                && url.getRawUserInfo() == null
                && url.getRawQuery() == null
                && url.getRawFragment() == null
                && (url.getPort() == -1 || url.getPort() == 443);
        } catch (Exception error) {
            return false;
        }
    }

    static String normalize(String input) {
        if (input == null) return "";
        String text = input.trim();
        if (!text.startsWith("https://") || !isAllowed(text)) return "";
        try {
            URI parsed = new URI(text);
            return "https://" + parsed.getHost().toLowerCase(Locale.ROOT) + "/";
        } catch (Exception error) {
            return "";
        }
    }
}
