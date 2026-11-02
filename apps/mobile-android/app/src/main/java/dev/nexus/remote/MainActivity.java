package dev.nexus.remote;

import android.app.Activity;
import android.os.Bundle;
import android.graphics.Color;
import android.graphics.Bitmap;
import android.graphics.Typeface;
import android.content.Context;
import android.net.http.SslError;
import android.view.View;
import android.view.ViewGroup;
import android.view.inputmethod.InputMethodManager;
import android.webkit.CookieManager;
import android.webkit.SslErrorHandler;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceError;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.net.URI;
import java.util.Locale;

/**
 * HTTPS-only, Tailscale-only thin client for the existing React dashboard.
 * No JavascriptInterface, no privileged device APIs and no embedded credentials.
 */
public final class MainActivity extends Activity {
    private static final String PREFS = "nexus.remote";
    private EditText address;
    private TextView banner;
    private WebView browser;
    private String allowedHost = "";
    private boolean pageFailed = false;

    private int dp(float v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    private boolean isAllowed(String value) {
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

    private String normalize(String input) {
        String text = input.trim();
        if (!text.startsWith("https://")) return "";
        if (!isAllowed(text)) return "";
        try {
            URI parsed = new URI(text);
            return "https://" + parsed.getHost().toLowerCase(Locale.ROOT) + "/";
        } catch (Exception error) { return ""; }
    }

    private void showStatus(String text, boolean problem) {
        banner.setText(text);
        banner.setTextColor(Color.parseColor(problem ? "#FF9B9B" : "#8FA5FF"));
    }

    private void connect() {
        String target = normalize(address.getText().toString());
        if (target.isEmpty()) {
            showStatus("Введи HTTPS-адрес NEXUS в Tailscale (*.ts.net).", true);
            return;
        }
        allowedHost = URI.create(target).getHost();
        pageFailed = false;
        getPreferences(MODE_PRIVATE).edit().putString(PREFS, target).apply();
        showStatus("Соединение с NEXUS…", false);
        browser.loadUrl(target);
        ((InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE))
            .hideSoftInputFromWindow(address.getWindowToken(), 0);
        address.clearFocus();
    }

    @Override
    public void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setStatusBarColor(Color.parseColor("#0B0C10"));
        getWindow().setNavigationBarColor(Color.parseColor("#0B0C10"));
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(dp(12), dp(14), dp(12), dp(8));
        root.setBackgroundColor(Color.parseColor("#0B0C10"));

        TextView title = new TextView(this);
        title.setText("NEXUS  /  REMOTE");
        title.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        title.setTextColor(Color.parseColor("#8FA5FF"));
        title.setTextSize(19);
        root.addView(title);

        TextView caption = new TextView(this);
        caption.setText("Приватное управление оркестратором через Tailscale");
        caption.setTextColor(Color.parseColor("#A3A8B4"));
        caption.setTextSize(12);
        caption.setPadding(0, dp(4), 0, dp(10));
        root.addView(caption);

        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        address = new EditText(this);
        address.setSingleLine(true);
        address.setTextSize(14);
        address.setHint("https://your-device.tailnet.ts.net");
        address.setTextColor(Color.WHITE);
        address.setHintTextColor(Color.GRAY);
        address.setInputType(android.text.InputType.TYPE_CLASS_TEXT |
            android.text.InputType.TYPE_TEXT_VARIATION_URI);
        address.setText(getPreferences(MODE_PRIVATE).getString(PREFS, ""));
        row.addView(address, new LinearLayout.LayoutParams(0, dp(52), 1.0f));

        Button open = new Button(this);
        open.setText("Открыть");
        open.setAllCaps(false);
        open.setOnClickListener(view -> connect());
        row.addView(open, new LinearLayout.LayoutParams(dp(98), dp(52)));
        root.addView(row);

        banner = new TextView(this);
        banner.setText("Подключи Tailscale на телефоне и главном ПК.");
        banner.setTextSize(12);
        banner.setTextColor(Color.parseColor("#A3A8B4"));
        banner.setPadding(0, dp(6), 0, dp(10));
        root.addView(banner);

        browser = new WebView(this);
        WebSettings settings = browser.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSupportMultipleWindows(false);
        CookieManager.getInstance().setAcceptThirdPartyCookies(browser, false);
        browser.setWebViewClient(new WebViewClient() {
            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                pageFailed = false;
                showStatus("Загрузка NEXUS…", false);
            }
            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) {
                    pageFailed = true;
                    showStatus("Не удалось открыть NEXUS. Проверь Tailscale и адрес сервера.", true);
                }
            }
            @Override
            public void onReceivedHttpError(WebView view, WebResourceRequest request, WebResourceResponse response) {
                if (request.isForMainFrame() && response.getStatusCode() >= 400) {
                    pageFailed = true;
                    showStatus("Сервер NEXUS вернул HTTP " + response.getStatusCode() + ".", true);
                }
            }
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                URI link;
                try { link = new URI(request.getUrl().toString()); }
                catch (Exception error) { return true; }
                return !isAllowed(link.toString()) ||
                    !link.getHost().equalsIgnoreCase(allowedHost);
            }
            @Override
            public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
                handler.cancel();
                pageFailed = true;
                showStatus("Ошибка TLS. Нужен действительный HTTPS Tailscale Serve.", true);
            }
            @Override
            public void onPageFinished(WebView view, String url) {
                if (!pageFailed && isAllowed(url) &&
                    URI.create(url).getHost().equalsIgnoreCase(allowedHost)) {
                    showStatus("Панель NEXUS загружена — введи ключ из приложения ПК.", false);
                }
            }
        });
        root.addView(browser, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, 0, 1.0f));
        setContentView(root);
        if (!address.getText().toString().isEmpty()) connect();
    }

    @Override
    public void onBackPressed() {
        if (browser != null && browser.canGoBack()) browser.goBack();
        else super.onBackPressed();
    }

    @Override
    protected void onDestroy() {
        if (browser != null) browser.destroy();
        super.onDestroy();
    }
}
