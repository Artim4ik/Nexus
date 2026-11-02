package dev.nexus.remote;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public final class RemoteUrlPolicyTest {
    @Test
    public void acceptsOnlyNamedTailscaleHttpsEndpoints() {
        assertTrue(RemoteUrlPolicy.isAllowed("https://nexus.tailnet.ts.net/"));
        assertTrue(RemoteUrlPolicy.isAllowed("https://NEXUS.TAILNET.TS.NET:443/dashboard"));
        assertTrue(RemoteUrlPolicy.isAllowed("https://nexus.tailnet.ts.net/settings"));
    }

    @Test
    public void rejectsLookalikeHostsAndPublicAddresses() {
        for (String url : new String[] {
            "https://nexus.tailnet.ts.net.attacker.example/",
            "https://nexus.tailnet.ts.net./",
            "https://ts.net/",
            "https://localhost/",
            "https://100.64.0.1/",
            "https://nexus.tailnet.ts.net@evil.example/",
            "https://nexus.tailnet.ts.net%2e.evil.example/"
        }) {
            assertFalse(url, RemoteUrlPolicy.isAllowed(url));
        }
    }

    @Test
    public void rejectsNonHttpsAndUnexpectedPorts() {
        for (String url : new String[] {
            "http://nexus.tailnet.ts.net/",
            "file:///nexus.tailnet.ts.net/",
            "javascript:alert(1)",
            "https://nexus.tailnet.ts.net:444/",
            "https://nexus.tailnet.ts.net:0/",
            "https://nexus.tailnet.ts.net:65535/"
        }) {
            assertFalse(url, RemoteUrlPolicy.isAllowed(url));
        }
    }

    @Test
    public void rejectsCredentialsQueriesFragmentsAndMalformedUris() {
        for (String url : new String[] {
            "https://user:pass@nexus.tailnet.ts.net/",
            "https://nexus.tailnet.ts.net/?key=secret",
            "https://nexus.tailnet.ts.net/#fragment",
            "https://nexus.tailnet.ts.net/has space",
            "",
            null
        }) {
            assertFalse(String.valueOf(url), RemoteUrlPolicy.isAllowed(url));
        }
    }

    @Test
    public void normalizesValidAddressesToCanonicalOrigin() {
        assertEquals("https://nexus.tailnet.ts.net/",
            RemoteUrlPolicy.normalize("  https://NEXUS.TAILNET.TS.NET:443/path  "));
        assertEquals("https://nexus.tailnet.ts.net/",
            RemoteUrlPolicy.normalize("https://nexus.tailnet.ts.net"));
    }

    @Test
    public void neverNormalizesInvalidOrUntrustedAddresses() {
        for (String url : new String[] {
            null,
            "",
            "HTTPS://nexus.tailnet.ts.net/",
            "http://nexus.tailnet.ts.net/",
            "https://nexus.tailnet.ts.net.evil.example/",
            "https://nexus.tailnet.ts.net/?token=secret",
            "https://user@nexus.tailnet.ts.net/"
        }) {
            assertEquals(String.valueOf(url), "", RemoteUrlPolicy.normalize(url));
        }
    }
}
