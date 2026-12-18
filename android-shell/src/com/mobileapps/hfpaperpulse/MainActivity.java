package com.mobileapps.hfpaperpulse;

import android.Manifest;
import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.res.AssetManager;
import android.graphics.Color;
import android.graphics.Insets;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.provider.MediaStore;
import android.text.TextUtils;
import android.util.Log;
import android.util.TypedValue;
import android.view.Display;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.ConsoleMessage;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.HorizontalScrollView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;
import org.json.JSONArray;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.io.PushbackInputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Socket;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.zip.GZIPInputStream;
import java.util.zip.InflaterInputStream;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Iterator;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import org.json.JSONObject;

public class MainActivity extends Activity {
    private static final String TAG = "HFPaperPulse";
    private static final String APP_HOST = "hfpaperpulse.app";
    private static final String APP_ORIGIN = "https://" + APP_HOST;
    private static final String LIVE_HOST = "127.0.0.1";
    private static final int LIVE_PORT = 4173;
    private static final int REQ_FILE_CHOOSER = 1001;
    private static final int REQ_POST_NOTIFICATIONS = 1002;

    private static final Set<String> ALLOWED_PROXY_HOSTS = new HashSet<>(Arrays.asList(
            "huggingface.co",
            "arxiv.org",
            "export.arxiv.org",
            "ar5iv.labs.arxiv.org",
            "api.semanticscholar.org",
            "translate.googleapis.com",
            "clients5.google.com",
            "api.mymemory.translated.net"
    ));

    private static final Set<String> ALLOWED_POST_HOSTS = new HashSet<>(Arrays.asList(
            "api-free.deepl.com",
            "api.deepl.com",
            "translate.googleapis.com",
            "clients5.google.com"
    ));

    private FrameLayout rootLayout;
    private WebView webView;
    private LinearLayout mirrorOverlay;
    private WebView mirrorWebView;
    private TextView mirrorTitleView;
    private LinearLayout mirrorTabRow;
    private ProgressBar mirrorProgressBar;
    private String mirrorCopyQuery = "";
    private volatile boolean useLiveServer = false;
    private ValueCallback<Uri[]> filePathCallback;
    private final Semaphore feedProxySemaphore = new Semaphore(8);
    private final ExecutorService localLlmExecutor = Executors.newFixedThreadPool(4);
    private final ConcurrentHashMap<String, HttpURLConnection> activeLocalLlmConns = new ConcurrentHashMap<>();
    private final ExecutorService httpProxyExecutor = Executors.newFixedThreadPool(4);
    private final ConcurrentHashMap<String, HttpURLConnection> activeHttpProxyConns = new ConcurrentHashMap<>();

    private static boolean isPrivateLanIpv4(String host) {
        if (host == null) return false;
        String[] parts = host.split("\\.");
        if (parts.length != 4) return false;
        int[] nums = new int[4];
        for (int i = 0; i < 4; i++) {
            try {
                int v = Integer.parseInt(parts[i]);
                if (v < 0 || v > 255) return false;
                nums[i] = v;
            } catch (NumberFormatException e) {
                return false;
            }
        }
        if (nums[0] == 10) return true;
        if (nums[0] == 192 && nums[1] == 168) return true;
        if (nums[0] == 172 && nums[1] >= 16 && nums[1] <= 31) return true;
        return false;
    }

    private boolean isAllowedLlmBridgeUrl(String targetUrl) {
        if (isAllowedLocalLlmUrl(targetUrl)) {
            return true;
        }
        // WHY: Many OpenAI-compatible cloud relays (and custom API gateways) omit CORS headers or
        // reject WebView OPTIONS preflights; routing SSRF-checked public HTTPS LLM endpoints through
        // Java HttpURLConnection avoids browser CORS while preserving strict private-IP protection.
        if (!isPublicHttpsFeedUrl(targetUrl)) {
            return false;
        }
        try {
            URL parsed = new URL(targetUrl);
            String path = parsed.getPath();
            if (path == null || path.isEmpty() || path.contains("..")) return false;
            return path.endsWith("/models") || path.endsWith("/chat/completions");
        } catch (Exception e) {
            return false;
        }
    }

    private static boolean isAllowedLocalLlmUrl(String targetUrl) {
        if (targetUrl == null || targetUrl.isEmpty()) return false;
        try {
            URL parsed = new URL(targetUrl);
            if (!"http".equalsIgnoreCase(parsed.getProtocol()) && !"https".equalsIgnoreCase(parsed.getProtocol())) {
                return false;
            }
            if (parsed.getUserInfo() != null) return false;
            String host = parsed.getHost() == null ? "" : parsed.getHost().toLowerCase(Locale.US);
            boolean isLocalOrLan = "127.0.0.1".equals(host) || "localhost".equals(host) || isPrivateLanIpv4(host);
            if (!isLocalOrLan) return false;
            int port = parsed.getPort();
            if (port < 1024 || port > 65535) return false;
            String path = parsed.getPath();
            if (path == null || (!"/v1".equals(path) && !path.startsWith("/v1/"))) return false;
            if (path.contains("..")) return false;
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    private static String quoteJsonString(String s) {
        if (s == null) return "\"\"";
        StringBuilder sb = new StringBuilder("\"");
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            switch (c) {
                case '"': sb.append("\\\""); break;
                case '\\': sb.append("\\\\"); break;
                case '\b': sb.append("\\b"); break;
                case '\f': sb.append("\\f"); break;
                case '\n': sb.append("\\n"); break;
                case '\r': sb.append("\\r"); break;
                case '\t': sb.append("\\t"); break;
                case '\u2028': sb.append("\\u2028"); break;
                case '\u2029': sb.append("\\u2029"); break;
                default:
                    if (c < 0x20) {
                        sb.append(String.format(Locale.US, "\\u%04x", (int) c));
                    } else {
                        sb.append(c);
                    }
            }
        }
        sb.append('"');
        return sb.toString();
    }

    private void emitLocalLlmEvent(String reqId, String type, String payload) {
        final String js = "window.__paperPulseLocalLlmEvent && window.__paperPulseLocalLlmEvent("
                + quoteJsonString(reqId) + "," + quoteJsonString(type) + "," + quoteJsonString(payload) + ");";
        runOnUiThread(() -> {
            if (webView != null) {
                webView.evaluateJavascript(js, null);
            }
        });
    }

    private void emitAsyncHttpProxyResult(String reqId, String payloadJson) {
        final String js = "window.__paperPulseHttpProxyEvent && window.__paperPulseHttpProxyEvent("
                + quoteJsonString(reqId) + "," + quoteJsonString(payloadJson) + ");";
        runOnUiThread(() -> {
            if (webView != null) {
                webView.evaluateJavascript(js, null);
            }
        });
    }

    // WHY: Xiaomi HyperOS / Android LTPO displays throttle WebView activities to 60Hz unless
    // the window explicitly requests the highest supported display mode matching native resolution.
    private void requestHighRefreshRate() {
        try {
            Display display = (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R)
                    ? getDisplay()
                    : getWindowManager().getDefaultDisplay();
            if (display == null) return;
            Display.Mode current = display.getMode();
            Display.Mode best = current;
            for (Display.Mode mode : display.getSupportedModes()) {
                if (mode.getPhysicalWidth() == current.getPhysicalWidth()
                        && mode.getPhysicalHeight() == current.getPhysicalHeight()
                        && mode.getRefreshRate() > best.getRefreshRate()) {
                    best = mode;
                }
            }
            WindowManager.LayoutParams lp = getWindow().getAttributes();
            lp.preferredDisplayModeId = best.getModeId();
            lp.preferredRefreshRate = best.getRefreshRate();
            getWindow().setAttributes(lp);
            Log.i(TAG, "Requested display mode " + best.getModeId() + " @ " + best.getRefreshRate() + "Hz");
        } catch (Exception e) {
            Log.w(TAG, "requestHighRefreshRate failed", e);
        }
    }

    private boolean isDebugBuild() {
        return (getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
    }

    private boolean isVpnTransportActive() {
        try {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return false;
            Network active = cm.getActiveNetwork();
            if (active == null) return false;
            NetworkCapabilities caps = cm.getNetworkCapabilities(active);
            return caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN);
        } catch (Exception ignored) {
            return false;
        }
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        if (isDebugBuild()) {
            WebView.setWebContentsDebuggingEnabled(true);
        }

        FrameLayout root = new FrameLayout(this);
        rootLayout = root;
        root.setBackgroundColor(Color.parseColor("#f4f7fb"));

        root.setOnApplyWindowInsetsListener((v, insets) -> {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                Insets bars = insets.getInsets(
                        WindowInsets.Type.systemBars()
                                | WindowInsets.Type.displayCutout()
                                | WindowInsets.Type.ime()
                );
                v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
            } else {
                v.setPadding(
                        insets.getSystemWindowInsetLeft(),
                        insets.getSystemWindowInsetTop(),
                        insets.getSystemWindowInsetRight(),
                        insets.getSystemWindowInsetBottom()
                );
            }
            return WindowInsets.CONSUMED;
        });

        webView = new WebView(this);
        webView.setBackgroundColor(Color.parseColor("#f4f7fb"));
        root.addView(webView, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
        ));
        setContentView(root);
        requestHighRefreshRate();

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            WindowInsetsController controller = getWindow().getInsetsController();
            if (controller != null) {
                controller.setSystemBarsAppearance(
                        WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS,
                        WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                );
            }
        }

        configureWebView(webView);
        DailyPushReceiver.ensureChannel(this);

        final String initialHash = extractSafeRouteHash(getIntent());
        new Thread(() -> {
            boolean reachable = isDebugBuild() && isLiveServerReachable();
            useLiveServer = reachable;
            Log.i(TAG, "Mode: " + (reachable ? "LIVE_PROXY (127.0.0.1:4173)" : "OFFLINE_BUNDLED (assets/www)"));
            runOnUiThread(() -> webView.loadUrl(APP_ORIGIN + "/" + initialHash));
        }).start();
    }

    private int dp(int value) {
        return Math.round(TypedValue.applyDimension(
                TypedValue.COMPLEX_UNIT_DIP, value, getResources().getDisplayMetrics()));
    }

    private void copyToClipboardWithToast(String text, String toastLabel) {
        if (text == null || text.trim().isEmpty()) return;
        try {
            ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm != null) {
                cm.setPrimaryClip(ClipData.newPlainText("ScholarPulse Query", text.trim()));
                Toast.makeText(this, toastLabel, Toast.LENGTH_SHORT).show();
            }
        } catch (Exception e) {
            Log.w(TAG, "copyToClipboard failed", e);
        }
    }

    private void emitMirrorImportUrl(String url) {
        if (url == null || url.isEmpty() || webView == null) return;
        final String js = "window.__paperPulseImportMirrorUrl && window.__paperPulseImportMirrorUrl("
                + quoteJsonString(url) + ");";
        runOnUiThread(() -> {
            if (webView != null) {
                webView.evaluateJavascript(js, null);
            }
        });
    }

    private void emitMirrorImportHtml(String url, String title, String html) {
        if (html == null || html.isEmpty() || webView == null) return;
        final String js = "window.__paperPulseImportMirrorHtml && window.__paperPulseImportMirrorHtml("
                + quoteJsonString(url == null ? "" : url) + ","
                + quoteJsonString(title == null ? "" : title) + ","
                + quoteJsonString(html) + ");";
        runOnUiThread(() -> {
            if (webView != null) {
                webView.evaluateJavascript(js, null);
            }
        });
    }

    /**
     * Extracts the live rendered DOM HTML from mirrorWebView (already past JS/TLS rendering)
     * and passes it directly back to ReaderPage for native Markdown + TOC conversion.
     */
    private void extractRenderedMirrorDomToReader() {
        if (mirrorWebView == null) return;
        final String currentUrl = mirrorWebView.getUrl();
        final String currentTitle = mirrorWebView.getTitle();
        if (currentUrl == null || !currentUrl.startsWith("https://")) {
            Toast.makeText(this, "当前页面尚未加载完成", Toast.LENGTH_SHORT).show();
            return;
        }
        // If already on a PDF URL, route straight to binary PDF parser
        if (currentUrl.toLowerCase(Locale.US).matches(".*\\.pdf(?:[?#].*)?$")) {
            closeMirrorOverlay();
            emitMirrorImportUrl(currentUrl);
            Toast.makeText(this, "正在解析 PDF 正文与目录…", Toast.LENGTH_SHORT).show();
            return;
        }
        final String extractJs = "(function(){try{"
                + "var root=document.querySelector('article,main,[role=\"main\"],.article-body,.hlFld-Fulltext,#fulltext,.fulltext-view')||document.body;"
                + "if(!root)return '';"
                + "var clone=root.cloneNode(true);"
                + "var junk=clone.querySelectorAll('script,style,noscript,iframe,nav,footer,header,.cookie,.banner,.ads');"
                + "for(var i=0;i<junk.length;i++){junk[i].remove();}"
                + "return (clone.innerHTML||'').slice(0,900000);"
                + "}catch(e){return '';}})()";
        mirrorWebView.evaluateJavascript(extractJs, rawJson -> {
            String html = "";
            if (rawJson != null && !rawJson.equals("null") && rawJson.length() >= 2) {
                try {
                    html = new JSONArray("[" + rawJson + "]").optString(0, "");
                } catch (Exception ignored) {
                }
            }
            closeMirrorOverlay();
            if (html.trim().length() >= 300) {
                emitMirrorImportHtml(currentUrl, currentTitle, html);
                Toast.makeText(this, "正在导入正文与目录至 App 原生排版…", Toast.LENGTH_SHORT).show();
            } else {
                emitMirrorImportUrl(currentUrl);
                Toast.makeText(this, "正在通过 URL 解析该页正文…", Toast.LENGTH_SHORT).show();
            }
        });
    }

    private void ensureMirrorOverlay() {
        if (mirrorOverlay != null || rootLayout == null) return;

        mirrorOverlay = new LinearLayout(this);
        mirrorOverlay.setOrientation(LinearLayout.VERTICAL);
        mirrorOverlay.setBackgroundColor(Color.parseColor("#ffffff"));
        mirrorOverlay.setVisibility(View.GONE);
        mirrorOverlay.setClickable(true);
        mirrorOverlay.setFocusable(true);

        // Top action bar
        LinearLayout topBar = new LinearLayout(this);
        topBar.setOrientation(LinearLayout.HORIZONTAL);
        topBar.setGravity(Gravity.CENTER_VERTICAL);
        topBar.setBackgroundColor(Color.parseColor("#0f172a"));
        topBar.setPadding(dp(10), dp(8), dp(10), dp(8));

        TextView backBtn = new TextView(this);
        backBtn.setText("← 精读");
        backBtn.setTextColor(Color.WHITE);
        backBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 13);
        backBtn.setTypeface(null, Typeface.BOLD);
        backBtn.setPadding(dp(10), dp(6), dp(10), dp(6));
        GradientDrawable backBg = new GradientDrawable();
        backBg.setColor(Color.parseColor("#1e293b"));
        backBg.setCornerRadius(dp(8));
        backBtn.setBackground(backBg);
        backBtn.setOnClickListener(v -> closeMirrorOverlay());
        topBar.addView(backBtn);

        mirrorTitleView = new TextView(this);
        mirrorTitleView.setText("开源聚合阅读");
        mirrorTitleView.setTextColor(Color.parseColor("#e2e8f0"));
        mirrorTitleView.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        mirrorTitleView.setSingleLine(true);
        mirrorTitleView.setEllipsize(TextUtils.TruncateAt.END);
        mirrorTitleView.setPadding(dp(8), 0, dp(8), 0);
        LinearLayout.LayoutParams titleLp = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
        topBar.addView(mirrorTitleView, titleLp);

        TextView copyBtn = new TextView(this);
        copyBtn.setText("复制词");
        copyBtn.setTextColor(Color.parseColor("#cbd5e1"));
        copyBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        copyBtn.setPadding(dp(9), dp(6), dp(9), dp(6));
        GradientDrawable copyBg = new GradientDrawable();
        copyBg.setColor(Color.parseColor("#1e293b"));
        copyBg.setCornerRadius(dp(8));
        copyBtn.setBackground(copyBg);
        copyBtn.setOnClickListener(v ->
                copyToClipboardWithToast(mirrorCopyQuery, "已复制检索词，可直接在页面搜索框粘贴"));
        LinearLayout.LayoutParams copyLp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        copyLp.setMarginEnd(dp(6));
        topBar.addView(copyBtn, copyLp);

        TextView importBtn = new TextView(this);
        importBtn.setText("提取正文与目录");
        importBtn.setTextColor(Color.WHITE);
        importBtn.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        importBtn.setTypeface(null, Typeface.BOLD);
        importBtn.setPadding(dp(11), dp(6), dp(11), dp(6));
        GradientDrawable importBg = new GradientDrawable();
        importBg.setColor(Color.parseColor("#059669"));
        importBg.setCornerRadius(dp(8));
        importBtn.setBackground(importBg);
        importBtn.setOnClickListener(v -> extractRenderedMirrorDomToReader());
        topBar.addView(importBtn);
        mirrorOverlay.addView(topBar, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

        // Horizontal mirror switcher strip
        HorizontalScrollView tabScroll = new HorizontalScrollView(this);
        tabScroll.setHorizontalScrollBarEnabled(false);
        tabScroll.setBackgroundColor(Color.parseColor("#1e293b"));
        tabScroll.setPadding(dp(8), dp(6), dp(8), dp(6));
        mirrorTabRow = new LinearLayout(this);
        mirrorTabRow.setOrientation(LinearLayout.HORIZONTAL);
        mirrorTabRow.setGravity(Gravity.CENTER_VERTICAL);
        tabScroll.addView(mirrorTabRow);
        mirrorOverlay.addView(tabScroll, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));

        // Thin loading progress bar
        mirrorProgressBar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        mirrorProgressBar.setMax(100);
        mirrorProgressBar.setProgress(0);
        mirrorProgressBar.setVisibility(View.GONE);
        mirrorOverlay.addView(mirrorProgressBar, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, dp(3)));

        // Embedded mirror WebView (bypasses X-Frame-Options while staying 100% inside ScholarPulse)
        mirrorWebView = new WebView(this);
        WebSettings ms = mirrorWebView.getSettings();
        ms.setJavaScriptEnabled(true);
        ms.setDomStorageEnabled(true);
        ms.setBuiltInZoomControls(true);
        ms.setDisplayZoomControls(false);
        ms.setUseWideViewPort(true);
        ms.setLoadWithOverviewMode(true);
        ms.setAllowFileAccess(false);
        ms.setAllowContentAccess(false);
        ms.setUserAgentString("Mozilla/5.0 (Linux; Android 15; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36");

        mirrorWebView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int newProgress) {
                if (mirrorProgressBar == null) return;
                if (newProgress >= 100) {
                    mirrorProgressBar.setVisibility(View.GONE);
                } else {
                    mirrorProgressBar.setVisibility(View.VISIBLE);
                    mirrorProgressBar.setProgress(newProgress);
                }
            }

            @Override
            public void onReceivedTitle(WebView view, String title) {
                if (mirrorTitleView != null && title != null && !title.trim().isEmpty()) {
                    mirrorTitleView.setText(title.trim());
                }
            }
        });

        mirrorWebView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri == null) return true;
                String scheme = uri.getScheme();
                if (!"https".equalsIgnoreCase(scheme) && !"http".equalsIgnoreCase(scheme)) {
                    return true;
                }
                String urlStr = uri.toString();
                if (urlStr.toLowerCase(Locale.US).matches(".*\\.pdf(?:[?#].*)?$")) {
                    closeMirrorOverlay();
                    emitMirrorImportUrl(urlStr);
                    Toast.makeText(MainActivity.this, "检测到 PDF，正在转入 App 内双语精读…", Toast.LENGTH_SHORT).show();
                    return true;
                }
                return false;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                if (mirrorTitleView != null && url != null) {
                    try {
                        String host = new URL(url).getHost();
                        if (host != null && !host.isEmpty()) {
                            mirrorTitleView.setText(host);
                        }
                    } catch (Exception ignored) {
                    }
                }
            }
        });

        mirrorWebView.setDownloadListener((url, userAgent, contentDisposition, mimetype, contentLength) -> {
            if (url != null && url.startsWith("https://")
                    && ((mimetype != null && mimetype.toLowerCase(Locale.US).contains("pdf"))
                    || url.toLowerCase(Locale.US).contains(".pdf"))) {
                closeMirrorOverlay();
                emitMirrorImportUrl(url);
                Toast.makeText(MainActivity.this, "已捕获 PDF，正在转入 App 内精读…", Toast.LENGTH_SHORT).show();
            }
        });

        mirrorOverlay.addView(mirrorWebView, new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f));

        rootLayout.addView(mirrorOverlay, new FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT));
    }

    private void openMirrorOverlay(final String initialUrl, final String tabsJson, final String copyQuery) {
        if (initialUrl == null || !isPublicHttpsFeedUrl(initialUrl)) {
            return;
        }
        runOnUiThread(() -> {
            ensureMirrorOverlay();
            if (mirrorOverlay == null || mirrorWebView == null || mirrorTabRow == null) return;
            mirrorCopyQuery = copyQuery == null ? "" : copyQuery.trim();
            mirrorTabRow.removeAllViews();

            try {
                JSONArray arr = new JSONArray(tabsJson == null ? "[]" : tabsJson);
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject item = arr.optJSONObject(i);
                    if (item == null) continue;
                    final String name = item.optString("name", "");
                    final String tabUrl = item.optString("url", "");
                    final boolean copyOnTap = item.optBoolean("copyQueryOnTap", false);
                    if (name.isEmpty() || !isPublicHttpsFeedUrl(tabUrl)) continue;

                    TextView chip = new TextView(this);
                    chip.setText(name);
                    chip.setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f);
                    chip.setTypeface(null, Typeface.BOLD);
                    boolean isInitial = tabUrl.equals(initialUrl);
                    chip.setTextColor(isInitial ? Color.WHITE : Color.parseColor("#cbd5e1"));
                    chip.setPadding(dp(10), dp(5), dp(10), dp(5));
                    GradientDrawable bg = new GradientDrawable();
                    bg.setColor(isInitial ? Color.parseColor("#0284c7") : Color.parseColor("#334155"));
                    bg.setCornerRadius(dp(14));
                    chip.setBackground(bg);

                    LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                            LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
                    lp.setMarginEnd(dp(6));
                    chip.setOnClickListener(v -> {
                        for (int j = 0; j < mirrorTabRow.getChildCount(); j++) {
                            View child = mirrorTabRow.getChildAt(j);
                            if (child instanceof TextView) {
                                TextView tv = (TextView) child;
                                boolean sel = (child == v);
                                tv.setTextColor(sel ? Color.WHITE : Color.parseColor("#cbd5e1"));
                                GradientDrawable g = new GradientDrawable();
                                g.setColor(sel ? Color.parseColor("#0284c7") : Color.parseColor("#334155"));
                                g.setCornerRadius(dp(14));
                                tv.setBackground(g);
                            }
                        }
                        if (copyOnTap && !mirrorCopyQuery.isEmpty()) {
                            copyToClipboardWithToast(mirrorCopyQuery, "已复制检索词，可在 " + name + " 直接粘贴");
                        }
                        mirrorWebView.loadUrl(tabUrl);
                    });
                    mirrorTabRow.addView(chip, lp);
                }
            } catch (Exception e) {
                Log.w(TAG, "Failed to parse mirror tabs JSON", e);
            }

            mirrorOverlay.setVisibility(View.VISIBLE);
            mirrorOverlay.bringToFront();
            mirrorWebView.loadUrl(initialUrl);
        });
    }

    private void closeMirrorOverlay() {
        runOnUiThread(() -> {
            if (mirrorOverlay != null) {
                mirrorOverlay.setVisibility(View.GONE);
            }
            if (mirrorWebView != null) {
                mirrorWebView.stopLoading();
            }
        });
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        String routeHash = extractSafeRouteHash(intent);
        if (!routeHash.isEmpty() && webView != null) {
            final String jsHash = quoteJsonString(routeHash);
            webView.post(() -> webView.evaluateJavascript("window.location.hash=" + jsHash + ";", null));
        }
    }

    private static String extractSafeRouteHash(Intent intent) {
        if (intent == null) return "";
        String raw = intent.getStringExtra(DailyPushReceiver.EXTRA_ROUTE_HASH);
        if (raw == null) return "";
        String trimmed = raw.trim();
        if (trimmed.startsWith("#/") && trimmed.length() <= 200 && !trimmed.contains("\n") && !trimmed.contains("\r")) {
            return trimmed;
        }
        return "";
    }

    private boolean isLiveServerReachable() {
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL("http://" + LIVE_HOST + ":" + LIVE_PORT + "/").openConnection();
            conn.setRequestMethod("HEAD");
            conn.setConnectTimeout(200);
            conn.setReadTimeout(250);
            int code = conn.getResponseCode();
            return code >= 200 && code < 400;
        } catch (IOException ignored) {
            return false;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private void configureWebView(WebView wv) {
        WebSettings s = wv.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(true);
        s.setSupportZoom(false);
        s.setBuiltInZoomControls(false);
        s.setDisplayZoomControls(false);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_COMPATIBILITY_MODE);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);

        wv.addJavascriptInterface(new NativeBridge(), "PaperPulseNative");

        wv.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onConsoleMessage(ConsoleMessage msg) {
                Log.d(TAG, "[WebView] " + msg.message() + " (" + msg.sourceId() + ":" + msg.lineNumber() + ")");
                return true;
            }

            @Override
            public boolean onShowFileChooser(
                    WebView view,
                    ValueCallback<Uri[]> callback,
                    FileChooserParams fileChooserParams
            ) {
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                }
                filePathCallback = callback;
                Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                intent.addCategory(Intent.CATEGORY_OPENABLE);
                intent.setType("*/*");
                // Allow selecting local PDFs, Markdown/text/HTML/TeX/archives, and JSON backups.
                String[] mimeTypes = new String[]{
                        "application/pdf",
                        "application/json",
                        "text/plain",
                        "text/markdown",
                        "text/html",
                        "application/x-tex",
                        "application/gzip",
                        "application/octet-stream"
                };
                intent.putExtra(Intent.EXTRA_MIME_TYPES, mimeTypes);
                try {
                    startActivityForResult(intent, REQ_FILE_CHOOSER);
                    return true;
                } catch (Exception e) {
                    Log.e(TAG, "Failed to open file chooser", e);
                    filePathCallback = null;
                    return false;
                }
            }
        });

        wv.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri == null || !APP_HOST.equalsIgnoreCase(uri.getHost())) {
                    return null;
                }

                String path = uri.getPath();
                if (path == null || path.isEmpty() || "/".equals(path)) {
                    path = "/index.html";
                }

                // Allowlisted academic proxy to bypass WebView CORS for HF/arXiv/Semantic Scholar
                if ("/_proxy".equals(path)) {
                    String target = uri.getQueryParameter("url");
                    return proxyAllowedAcademicUrl(target);
                }

                // SSRF-hardened + GZIP-aware public HTTPS proxy for user-managed RSS/Atom/API feeds
                if ("/_feed_proxy".equals(path)) {
                    String target = uri.getQueryParameter("url");
                    return proxyPublicFeedUrl(target);
                }

                if ("/sw.js".equals(path) || "/registerSW.js".equals(path)) {
                    String noopSw = "self.addEventListener('install',()=>self.skipWaiting());"
                            + "self.addEventListener('activate',()=>self.registration.unregister());";
                    return makeResponse("application/javascript", "utf-8", 200, "OK",
                            new ByteArrayInputStream(noopSw.getBytes(StandardCharsets.UTF_8)));
                }

                if (useLiveServer && "GET".equalsIgnoreCase(request.getMethod())) {
                    WebResourceResponse live = fetchFromLiveServer(path, uri.getEncodedQuery());
                    if (live != null) {
                        return live;
                    }
                    useLiveServer = false;
                }

                return serveFromAssets(path);
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri == null) return false;
                if (APP_HOST.equalsIgnoreCase(uri.getHost())) {
                    return false;
                }
                String scheme = uri.getScheme();
                if ("http".equalsIgnoreCase(scheme) || "https".equalsIgnoreCase(scheme)) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, uri));
                        return true;
                    } catch (Exception e) {
                        Log.w(TAG, "Failed to open external URI: " + uri, e);
                    }
                }
                return false;
            }
        });
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == REQ_FILE_CHOOSER) {
            if (filePathCallback != null) {
                Uri[] results = null;
                if (resultCode == RESULT_OK && data != null && data.getData() != null) {
                    results = new Uri[]{data.getData()};
                }
                filePathCallback.onReceiveValue(results);
                filePathCallback = null;
            }
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    private boolean isAllowedAcademicUrl(String rawUrl) {
        if (rawUrl == null || rawUrl.isEmpty()) return false;
        try {
            URL parsed = new URL(rawUrl);
            if (!"https".equalsIgnoreCase(parsed.getProtocol())) return false;
            String host = parsed.getHost() == null ? "" : parsed.getHost().toLowerCase(Locale.US);
            return ALLOWED_PROXY_HOSTS.contains(host);
        } catch (Exception e) {
            return false;
        }
    }

    private WebResourceResponse proxyAllowedAcademicUrl(String targetUrl) {
        if (!isAllowedAcademicUrl(targetUrl)) {
            return makeResponse("text/plain", "utf-8", 403, "Forbidden Host",
                    new ByteArrayInputStream("Forbidden proxy target".getBytes(StandardCharsets.UTF_8)));
        }
        try {
            String currentUrl = targetUrl;
            HttpURLConnection conn = null;
            for (int redirects = 0; redirects < 6; redirects++) {
                conn = (HttpURLConnection) new URL(currentUrl).openConnection();
                conn.setInstanceFollowRedirects(false);
                conn.setConnectTimeout(10000);
                conn.setReadTimeout(25000);
                conn.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 ScholarPulse/3.5");
                conn.setRequestProperty("Accept", "application/json, text/markdown, text/html, application/xml, application/pdf, application/gzip, */*");
                int status = conn.getResponseCode();
                if (status >= 300 && status < 400) {
                    String loc = conn.getHeaderField("Location");
                    conn.disconnect();
                    if (loc == null) break;
                    URL next = new URL(new URL(currentUrl), loc);
                    if (!isAllowedAcademicUrl(next.toString()) && !isPublicHttpsFeedUrl(next.toString())) {
                        return makeResponse("text/plain", "utf-8", 403, "Blocked Redirect",
                                new ByteArrayInputStream("Blocked redirect target".getBytes(StandardCharsets.UTF_8)));
                    }
                    currentUrl = next.toString();
                    continue;
                }
                InputStream stream = (status >= 400) ? conn.getErrorStream() : conn.getInputStream();
                if (stream == null) {
                    stream = new ByteArrayInputStream(new byte[0]);
                }
                String contentType = conn.getContentType();
                String mime = "application/octet-stream";
                if (contentType != null && !contentType.isEmpty()) {
                    mime = contentType.split(";")[0].trim();
                }
                return makeResponse(mime, isTextMime(mime) ? "utf-8" : null, status,
                        conn.getResponseMessage() != null ? conn.getResponseMessage() : "OK", stream);
            }
            return makeResponse("text/plain", "utf-8", 502, "Too Many Redirects",
                    new ByteArrayInputStream("Too many redirects".getBytes(StandardCharsets.UTF_8)));
        } catch (IOException e) {
            Log.w(TAG, "Academic proxy failed for " + targetUrl, e);
            return makeResponse("text/plain", "utf-8", 502, "Proxy Fetch Failed",
                    new ByteArrayInputStream(("Proxy error: " + e.getMessage()).getBytes(StandardCharsets.UTF_8)));
        }
    }

    private static boolean isRawIpLiteral(String host) {
        if (host == null || host.isEmpty()) return true;
        if (host.startsWith("[") || host.contains(":")) return true; // IPv6 literal
        // Reject IPv4 dotted-quad, integer, hex (0x...), or octal literals by requiring an alphabetic TLD
        String[] labels = host.split("\\.");
        if (labels.length < 2) return true;
        String tld = labels[labels.length - 1];
        return !tld.matches("^[a-z]{2,}$") && !tld.matches("^xn--[a-z0-9-]+$");
    }

    private boolean isBlockedResolvedAddress(InetAddress addr) {
        if (addr.isAnyLocalAddress()
                || addr.isLoopbackAddress()
                || addr.isLinkLocalAddress()
                || addr.isMulticastAddress()) {
            return true;
        }
        boolean vpnActive = isVpnTransportActive();
        byte[] raw = addr.getAddress();
        if (raw.length == 4) {
            int b0 = raw[0] & 0xFF;
            int b1 = raw[1] & 0xFF;
            // Block 0.0.0.0/8, 10.0.0.0/8, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12,
            // 192.168.0.0/16, and 240.0.0.0/4 reserved ranges unconditionally.
            if (b0 == 0 || b0 == 10 || b0 == 127 || b0 >= 240) return true;
            if (b0 == 169 && b1 == 254) return true;
            if (b0 == 172 && (b1 >= 16 && b1 <= 31)) return true;
            if (b0 == 192 && b1 == 168) return true;
            // WHY: Only allow Fake-IP VPN ranges (198.18.0.0/15, 100.64.0.0/10) when Android reports
            // an active TRANSPORT_VPN (Clash/Mihomo/sing-box TUN), blocking them on direct LAN.
            if (!vpnActive) {
                if (b0 == 198 && (b1 == 18 || b1 == 19)) return true;
                if (b0 == 100 && (b1 >= 64 && b1 <= 127)) return true;
            }
        } else if (raw.length == 16) {
            int b0 = raw[0] & 0xFF;
            int b1 = raw[1] & 0xFF;
            // Block IPv6 ULA (fc00::/7) unless active VPN Fake-IPv6
            if ((b0 & 0xFE) == 0xFC && !vpnActive) return true;
            // Block IPv6 6to4 (2002::/16), Teredo (2001:0000::/32), NAT64 (64:ff9b::/96)
            if (b0 == 0x20 && b1 == 0x02) return true;
            if (b0 == 0x20 && b1 == 0x01 && raw[2] == 0 && raw[3] == 0) return true;
            if (b0 == 0x00 && b1 == 0x64 && (raw[2] & 0xFF) == 0xFF && (raw[3] & 0xFF) == 0x9B) return true;
            // Block IPv4-compatible / IPv4-mapped (::/96 or ::ffff:0:0/96)
            boolean zeroPrefix10 = true;
            for (int i = 0; i < 10; i++) {
                if (raw[i] != 0) { zeroPrefix10 = false; break; }
            }
            if (zeroPrefix10) return true;
        }
        return false;
    }

    private boolean isPublicHttpsFeedUrl(String rawUrl) {
        if (rawUrl == null || rawUrl.isEmpty()) return false;
        try {
            URL parsed = new URL(rawUrl);
            if (!"https".equalsIgnoreCase(parsed.getProtocol())) return false;
            if (parsed.getUserInfo() != null && !parsed.getUserInfo().isEmpty()) return false;
            int port = parsed.getPort();
            if (port != -1 && port != 443) return false;
            String host = parsed.getHost();
            if (host == null || host.isEmpty()) return false;
            String lower = host.toLowerCase(Locale.US);
            if (isRawIpLiteral(lower)) return false;
            if (!lower.contains(".")
                    || "localhost".equals(lower)
                    || lower.endsWith(".local")
                    || lower.endsWith(".internal")
                    || lower.endsWith(".lan")
                    || lower.endsWith(".home.arpa")) {
                return false;
            }
            try {
                InetAddress[] resolved = InetAddress.getAllByName(host);
                if (resolved == null || resolved.length == 0) return false;
                for (InetAddress addr : resolved) {
                    if (isBlockedResolvedAddress(addr)) return false;
                }
            } catch (IOException dnsErr) {
                // WHY: Under Android Wi-Fi HTTP proxy mode, local DNS may fail while the system
                // HTTP proxy resolves the public FQDN; fail closed when no system proxy is set.
                String sysProxy = System.getProperty("https.proxyHost");
                if (sysProxy == null || sysProxy.trim().isEmpty()) {
                    Log.w(TAG, "DNS failed with no system proxy; blocking " + host);
                    return false;
                }
                Log.d(TAG, "Local DNS skipped under system proxy for " + host + ": " + dnsErr.getMessage());
            }
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    private WebResourceResponse makeSsrfBlockedResponse(String reason) {
        Map<String, String> headers = new HashMap<>();
        headers.put("Access-Control-Allow-Origin", APP_ORIGIN);
        headers.put("Cache-Control", "no-store");
        headers.put("X-Proxy-Error", "SSRF_BLOCKED");
        return new WebResourceResponse(
                "text/plain",
                "utf-8",
                403,
                "Forbidden",
                headers,
                new ByteArrayInputStream(reason.getBytes(StandardCharsets.UTF_8))
        );
    }

    private WebResourceResponse proxyPublicFeedUrl(String targetUrl) {
        if (!isPublicHttpsFeedUrl(targetUrl)) {
            return makeSsrfBlockedResponse("Blocked non-public or non-HTTPS feed target");
        }
        try {
            if (!feedProxySemaphore.tryAcquire(5, TimeUnit.SECONDS)) {
                return makeResponse("text/plain", "utf-8", 503, "Proxy Busy",
                        new ByteArrayInputStream("Too many concurrent feed proxy requests".getBytes(StandardCharsets.UTF_8)));
            }
        } catch (InterruptedException ie) {
            Thread.currentThread().interrupt();
            return makeResponse("text/plain", "utf-8", 503, "Proxy Interrupted",
                    new ByteArrayInputStream("Proxy request interrupted".getBytes(StandardCharsets.UTF_8)));
        }
        final int MAX_BYTES = 4 * 1024 * 1024;
        try {
            String currentUrl = targetUrl;
            for (int redirects = 0; redirects < 6; redirects++) {
                HttpURLConnection conn = (HttpURLConnection) new URL(currentUrl).openConnection();
                conn.setInstanceFollowRedirects(false);
                conn.setConnectTimeout(6000);
                conn.setReadTimeout(12000);
                conn.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 ScholarPulse/3.5");
                conn.setRequestProperty("Accept", "text/html,application/xhtml+xml,application/xml;q=0.9,application/pdf;q=0.9,image/webp,image/png,image/jpeg,image/gif;q=0.8,application/json;q=0.8,*/*;q=0.7");
                conn.setRequestProperty("Accept-Language", "en-US,en;q=0.9,zh-CN;q=0.8");
                conn.setRequestProperty("Accept-Encoding", "gzip, deflate");
                int status = conn.getResponseCode();
                if (status >= 300 && status < 400) {
                    String loc = conn.getHeaderField("Location");
                    conn.disconnect();
                    if (loc == null) break;
                    URL next = new URL(new URL(currentUrl), loc);
                    if (!isPublicHttpsFeedUrl(next.toString())) {
                        return makeSsrfBlockedResponse("Blocked redirect to non-public or non-HTTPS target");
                    }
                    currentUrl = next.toString();
                    continue;
                }
                InputStream rawStream = (status >= 400) ? conn.getErrorStream() : conn.getInputStream();
                if (rawStream == null) {
                    conn.disconnect();
                    return makeResponse("text/plain", "utf-8", status, "Empty", new ByteArrayInputStream(new byte[0]));
                }
                String contentType = conn.getContentType();
                String mime = "text/plain";
                if (contentType != null && !contentType.isEmpty()) {
                    mime = contentType.split(";")[0].trim().toLowerCase(Locale.US);
                }
                PushbackInputStream pb = new PushbackInputStream(rawStream, 5);
                byte[] magic = new byte[5];
                int readMagic = pb.read(magic);
                boolean isGzipMagic = readMagic >= 2 && (magic[0] & 0xFF) == 0x1F && (magic[1] & 0xFF) == 0x8B;
                boolean isPdfMagic = readMagic == 5
                        && magic[0] == '%' && magic[1] == 'P' && magic[2] == 'D' && magic[3] == 'F' && magic[4] == '-';
                if (readMagic > 0) {
                    pb.unread(magic, 0, readMagic);
                }
                if (isPdfMagic && !mime.contains("pdf")) {
                    mime = "application/pdf";
                }
                boolean isPdfMime = mime.contains("pdf");
                boolean isRasterImageMime = mime.equals("image/png")
                        || mime.equals("image/jpeg")
                        || mime.equals("image/jpg")
                        || mime.equals("image/webp")
                        || mime.equals("image/gif");
                boolean isArchiveMime = mime.contains("gzip")
                        || mime.contains("octet-stream")
                        || mime.contains("download")
                        || mime.contains("tar")
                        || mime.contains("zip");
                boolean isBinaryPdfOrArchive = isPdfMime || isArchiveMime;
                int maxBytesForResponse = isBinaryPdfOrArchive
                        ? (24 * 1024 * 1024)
                        : isRasterImageMime
                                ? (8 * 1024 * 1024)
                                : MAX_BYTES;

                String contentEncoding = conn.getContentEncoding();
                String lowerEnc = contentEncoding != null ? contentEncoding.toLowerCase(Locale.US) : "";
                boolean shouldGunzip = (!isArchiveMime && !isRasterImageMime && (isGzipMagic || lowerEnc.contains("gzip")))
                        || ((isPdfMime || isRasterImageMime) && lowerEnc.contains("gzip"));
                boolean shouldInflate = !isBinaryPdfOrArchive && !isRasterImageMime && !shouldGunzip && lowerEnc.contains("deflate");
                InputStream effective = shouldGunzip
                        ? new GZIPInputStream(pb)
                        : shouldInflate
                                ? new InflaterInputStream(pb)
                                : pb;

                ByteArrayOutputStream out = new ByteArrayOutputStream();
                byte[] buf = new byte[8192];
                int n;
                int total = 0;
                boolean truncated = false;
                while ((n = effective.read(buf)) != -1) {
                    total += n;
                    if (total > maxBytesForResponse) {
                        truncated = true;
                        break;
                    }
                    out.write(buf, 0, n);
                }
                effective.close();
                String reasonMsg = conn.getResponseMessage() != null ? conn.getResponseMessage() : "OK";
                conn.disconnect();

                if (truncated) {
                    return makeResponse("text/plain", "utf-8", 413, "Payload Too Large",
                            new ByteArrayInputStream("Payload exceeds size limit".getBytes(StandardCharsets.UTF_8)));
                }
                return makeResponse(mime, isTextMime(mime) ? "utf-8" : null, status, reasonMsg, new ByteArrayInputStream(out.toByteArray()));
            }
            return makeResponse("text/plain", "utf-8", 502, "Too Many Redirects",
                    new ByteArrayInputStream("Too many redirects".getBytes(StandardCharsets.UTF_8)));
        } catch (IOException e) {
            Log.w(TAG, "Feed proxy failed for " + targetUrl, e);
            return makeResponse("text/plain", "utf-8", 502, "Feed Proxy Failed",
                    new ByteArrayInputStream(("Feed proxy error: " + e.getMessage()).getBytes(StandardCharsets.UTF_8)));
        } finally {
            feedProxySemaphore.release();
        }
    }

    private WebResourceResponse fetchFromLiveServer(String path, String query) {
        try {
            String target = "http://" + LIVE_HOST + ":" + LIVE_PORT + path
                    + (query != null && !query.isEmpty() ? "?" + query : "");
            HttpURLConnection conn = (HttpURLConnection) new URL(target).openConnection();
            conn.setConnectTimeout(400);
            conn.setReadTimeout(3000);
            conn.setRequestProperty("Host", "localhost:" + LIVE_PORT);
            int code = conn.getResponseCode();
            InputStream stream = (code >= 400) ? conn.getErrorStream() : conn.getInputStream();
            if (stream == null) {
                stream = new ByteArrayInputStream(new byte[0]);
            }
            String contentType = conn.getContentType();
            String mime = guessMime(path);
            if (contentType != null && !contentType.isEmpty()) {
                mime = contentType.split(";")[0].trim();
            }
            return makeResponse(mime, isTextMime(mime) ? "utf-8" : null, code,
                    conn.getResponseMessage() != null ? conn.getResponseMessage() : "OK", stream);
        } catch (IOException e) {
            return null;
        }
    }

    private WebResourceResponse serveFromAssets(String path) {
        String clean = path.startsWith("/") ? path.substring(1) : path;
        if (clean.isEmpty()) clean = "index.html";
        AssetManager assets = getAssets();
        try {
            InputStream in = assets.open("www/" + clean);
            String mime = guessMime(clean);
            return makeResponse(mime, isTextMime(mime) ? "utf-8" : null, 200, "OK", in);
        } catch (IOException e) {
            if (!clean.contains(".")) {
                try {
                    return makeResponse("text/html", "utf-8", 200, "OK", assets.open("www/index.html"));
                } catch (IOException ignored) {
                }
            }
            return makeResponse("text/plain", "utf-8", 404, "Not Found",
                    new ByteArrayInputStream("Not Found".getBytes(StandardCharsets.UTF_8)));
        }
    }

    private static String sanitizeReasonPhrase(String reason, int statusCode) {
        if (reason != null) {
            StringBuilder sb = new StringBuilder(reason.length());
            for (int i = 0; i < reason.length(); i++) {
                char c = reason.charAt(i);
                if (c >= 0x20 && c <= 0x7E) {
                    sb.append(c);
                }
            }
            String cleaned = sb.toString().trim();
            if (!cleaned.isEmpty()) {
                return cleaned;
            }
        }
        return (statusCode >= 200 && statusCode < 300) ? "OK" : "HTTP " + statusCode;
    }

    private WebResourceResponse makeResponse(String mime, String encoding, int code, String reason, InputStream data) {
        // WHY: Android WebResourceResponse throws IllegalArgumentException (crashing the app) on empty
        // HTTP/2 reason phrases, non-ASCII reason chars, or 3xx/out-of-range status codes.
        int safeCode = (code >= 100 && code <= 599 && (code < 300 || code >= 400)) ? code : 502;
        String safeReason = sanitizeReasonPhrase(reason, safeCode);
        String safeMime = (mime != null && !mime.trim().isEmpty()) ? mime.trim() : "application/octet-stream";
        Map<String, String> headers = new HashMap<>();
        headers.put("Access-Control-Allow-Origin", APP_ORIGIN);
        headers.put("Cache-Control", "no-store");
        return new WebResourceResponse(safeMime, encoding, safeCode, safeReason, headers, data);
    }

    private static boolean isTextMime(String mime) {
        return mime.startsWith("text/")
                || mime.contains("javascript")
                || mime.contains("json")
                || mime.contains("svg")
                || mime.contains("xml");
    }

    private static String guessMime(String path) {
        String lower = path.toLowerCase(Locale.US);
        if (lower.endsWith(".html") || lower.endsWith(".htm")) return "text/html";
        if (lower.endsWith(".js") || lower.endsWith(".mjs")) return "application/javascript";
        if (lower.endsWith(".css")) return "text/css";
        if (lower.endsWith(".json") || lower.endsWith(".webmanifest")) return "application/json";
        if (lower.endsWith(".md")) return "text/markdown";
        if (lower.endsWith(".svg")) return "image/svg+xml";
        if (lower.endsWith(".png")) return "image/png";
        if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "image/jpeg";
        if (lower.endsWith(".webp")) return "image/webp";
        if (lower.endsWith(".ico")) return "image/x-icon";
        if (lower.endsWith(".woff2")) return "font/woff2";
        if (lower.endsWith(".woff")) return "font/woff";
        if (lower.endsWith(".ttf")) return "font/ttf";
        return "application/octet-stream";
    }

    private class NativeBridge {
        @JavascriptInterface
        public boolean isProxyAvailable() {
            return true;
        }

        @JavascriptInterface
        public boolean isLocalLlmProxyAvailable() {
            return true;
        }

        @JavascriptInterface
        public void startLocalLlmRequest(String reqId, String method, String targetUrl, String authHeader, String body) {
            final String safeReqId = (reqId == null ? "" : reqId).replaceAll("[^a-zA-Z0-9_-]", "");
            if (safeReqId.isEmpty()) return;
            final String safeMethod = "GET".equalsIgnoreCase(method) ? "GET" : "POST";
            localLlmExecutor.submit(() -> {
                if (!isAllowedLlmBridgeUrl(targetUrl)) {
                    emitLocalLlmEvent(safeReqId, "error", "仅允许通过原生桥接访问公开 HTTPS 的 /models 或 /chat/completions 接口，或本机/局域网 :1024-65535/v1 网关");
                    return;
                }
                HttpURLConnection conn = null;
                try {
                    URL parsed = new URL(targetUrl);
                    conn = (HttpURLConnection) parsed.openConnection();
                    activeLocalLlmConns.put(safeReqId, conn);
                    conn.setInstanceFollowRedirects(false);
                    conn.setRequestMethod(safeMethod);
                    conn.setConnectTimeout(10000);
                    conn.setReadTimeout(120000);
                    conn.setRequestProperty("User-Agent", "ScholarPulse/3.6 (Android)");
                    conn.setRequestProperty("Accept", "text/event-stream, application/json, */*");
                    if (authHeader != null && !authHeader.isEmpty()) {
                        conn.setRequestProperty("Authorization", authHeader.replaceAll("[\\r\\n]+", ""));
                    }
                    if ("POST".equals(safeMethod)) {
                        conn.setDoOutput(true);
                        conn.setRequestProperty("Content-Type", "application/json");
                        byte[] outBytes = (body == null ? "" : body).getBytes(StandardCharsets.UTF_8);
                        try (OutputStream os = conn.getOutputStream()) {
                            os.write(outBytes);
                        }
                    }
                    int status = conn.getResponseCode();
                    String statusText = conn.getResponseMessage() != null ? conn.getResponseMessage() : "OK";
                    String contentType = conn.getContentType() != null ? conn.getContentType() : "application/json";
                    String magpieModel = conn.getHeaderField("X-Magpie-Model");
                    String metaJson = "{\"status\":" + status
                            + ",\"statusText\":" + quoteJsonString(statusText)
                            + ",\"contentType\":" + quoteJsonString(contentType)
                            + ",\"magpieModel\":" + quoteJsonString(magpieModel == null ? "" : magpieModel) + "}";
                    emitLocalLlmEvent(safeReqId, "meta", metaJson);

                    InputStream is = (status >= 400) ? conn.getErrorStream() : conn.getInputStream();
                    if (is != null) {
                        try (InputStreamReader reader = new InputStreamReader(is, StandardCharsets.UTF_8)) {
                            char[] buf = new char[1024];
                            int totalChars = 0;
                            int n;
                            while ((n = reader.read(buf)) != -1) {
                                totalChars += n;
                                if (totalChars > 8 * 1024 * 1024) {
                                    break;
                                }
                                emitLocalLlmEvent(safeReqId, "chunk", new String(buf, 0, n));
                            }
                        }
                    }
                    emitLocalLlmEvent(safeReqId, "done", "");
                } catch (Exception e) {
                    Log.w(TAG, "Local LLM bridge failed for " + targetUrl, e);
                    emitLocalLlmEvent(safeReqId, "error", String.valueOf(e.getMessage()));
                } finally {
                    activeLocalLlmConns.remove(safeReqId);
                    if (conn != null) {
                        conn.disconnect();
                    }
                }
            });
        }

        @JavascriptInterface
        public void cancelLocalLlmRequest(String reqId) {
            final String safeReqId = (reqId == null ? "" : reqId).replaceAll("[^a-zA-Z0-9_-]", "");
            final HttpURLConnection conn = activeLocalLlmConns.remove(safeReqId);
            if (conn != null) {
                localLlmExecutor.submit(conn::disconnect);
            }
        }

        @JavascriptInterface
        public String proxyPushRequest(String method, String targetUrl, String contentType, String headersJson, String body) {
            try {
                if (!isPublicHttpsFeedUrl(targetUrl)) {
                    return "{\"status\":403,\"error\":\"出于 SSRF 防护限制，仅允许公开 HTTPS 推送地址\"}";
                }
                final String safeMethod = "GET".equalsIgnoreCase(method) ? "GET" : "POST";
                String currentUrl = targetUrl;
                HttpURLConnection conn = null;
                for (int redirects = 0; redirects < 3; redirects++) {
                    conn = (HttpURLConnection) new URL(currentUrl).openConnection();
                    conn.setInstanceFollowRedirects(false);
                    conn.setRequestMethod(safeMethod);
                    conn.setConnectTimeout(6000);
                    conn.setReadTimeout(10000);
                    conn.setRequestProperty("User-Agent", "ScholarPulse/3.6 (Android)");
                    if (headersJson != null && !headersJson.trim().isEmpty()) {
                        try {
                            JSONObject hObj = new JSONObject(headersJson);
                            Iterator<String> keys = hObj.keys();
                            while (keys.hasNext()) {
                                String k = keys.next();
                                if (k == null) continue;
                                String cleanKey = k.replaceAll("[\\r\\n:]+", "").trim();
                                if (cleanKey.isEmpty() || "host".equalsIgnoreCase(cleanKey)) continue;
                                String val = hObj.optString(k, "").replaceAll("[\\r\\n]+", "");
                                conn.setRequestProperty(cleanKey, val);
                            }
                        } catch (Exception ignored) {
                        }
                    }
                    if ("POST".equals(safeMethod)) {
                        conn.setDoOutput(true);
                        String safeCt = (contentType == null || contentType.isEmpty())
                                ? "application/json; charset=utf-8"
                                : contentType.replaceAll("[\\r\\n]+", "");
                        conn.setRequestProperty("Content-Type", safeCt);
                        byte[] outBytes = (body == null ? "" : body).getBytes(StandardCharsets.UTF_8);
                        try (OutputStream os = conn.getOutputStream()) {
                            os.write(outBytes);
                        }
                    }
                    int status = conn.getResponseCode();
                    if (status >= 300 && status < 400 && "GET".equals(safeMethod)) {
                        String loc = conn.getHeaderField("Location");
                        conn.disconnect();
                        if (loc == null) break;
                        URL next = new URL(new URL(currentUrl), loc);
                        if (!isPublicHttpsFeedUrl(next.toString())) {
                            return "{\"status\":403,\"error\":\"Blocked non-public push redirect\"}";
                        }
                        currentUrl = next.toString();
                        continue;
                    }
                    InputStream is = (status >= 400) ? conn.getErrorStream() : conn.getInputStream();
                    ByteArrayOutputStream baos = new ByteArrayOutputStream();
                    if (is != null) {
                        byte[] buf = new byte[4096];
                        int total = 0;
                        int n;
                        while ((n = is.read(buf)) != -1) {
                            int toWrite = Math.min(n, 256 * 1024 - total);
                            if (toWrite <= 0) break;
                            baos.write(buf, 0, toWrite);
                            total += toWrite;
                            if (total >= 256 * 1024) break;
                        }
                        is.close();
                    }
                    conn.disconnect();
                    String respBody = new String(baos.toByteArray(), StandardCharsets.UTF_8);
                    return "{\"status\":" + status + ",\"body\":" + quoteJson(respBody) + "}";
                }
                return "{\"status\":502,\"error\":\"Too many redirects\"}";
            } catch (Exception e) {
                Log.w(TAG, "proxyPushRequest failed for " + targetUrl, e);
                return "{\"status\":502,\"error\":" + quoteJson(String.valueOf(e.getMessage())) + "}";
            }
        }

        @JavascriptInterface
        public String getNotificationPermissionStatus() {
            if (DailyPushReceiver.hasNotificationPermission(MainActivity.this)) {
                return "granted";
            }
            if (Build.VERSION.SDK_INT >= 33) {
                if (shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS)) {
                    return "denied";
                }
                return "prompt";
            }
            return "denied";
        }

        @JavascriptInterface
        public void requestNotificationPermission() {
            runOnUiThread(() -> {
                DailyPushReceiver.ensureChannel(MainActivity.this);
                if (Build.VERSION.SDK_INT >= 33
                        && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                                != PackageManager.PERMISSION_GRANTED) {
                    requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, REQ_POST_NOTIFICATIONS);
                } else if (!DailyPushReceiver.hasNotificationPermission(MainActivity.this)) {
                    Toast.makeText(MainActivity.this, "请在系统设置中开启 ScholarPulse 通知权限", Toast.LENGTH_LONG).show();
                }
            });
        }

        @JavascriptInterface
        public String showLocalNotification(String title, String body, String routeHash) {
            boolean posted = DailyPushReceiver.showNotification(MainActivity.this, title, body, routeHash);
            if (posted) {
                return "{\"ok\":true,\"message\":\"已发送至本机系统通知栏\"}";
            }
            return "{\"ok\":false,\"message\":\"系统通知权限未开启，请先点击「开启系统通知权限」\"}";
        }

        @JavascriptInterface
        public String scheduleDailyPush(
                boolean enabled,
                int hour,
                int minute,
                int secondHour,
                int secondMinute,
                boolean includeWeekends,
                String title,
                String body
        ) {
            long nextMs = DailyPushReceiver.saveAndSchedule(
                    MainActivity.this,
                    enabled,
                    hour,
                    minute,
                    secondHour,
                    secondMinute,
                    includeWeekends,
                    title,
                    body
            );
            if (!enabled) {
                return "{\"ok\":true,\"nextTriggerMs\":0,\"message\":\"已取消 Android 每日定时提醒\"}";
            }
            if (nextMs > 0L) {
                return "{\"ok\":true,\"nextTriggerMs\":" + nextMs + ",\"message\":\"已注册 Android 每日系统通知提醒\"}";
            }
            return "{\"ok\":false,\"nextTriggerMs\":0,\"message\":\"注册 Android 定时提醒失败，请检查系统电池优化设置\"}";
        }

        @JavascriptInterface
        public void startAsyncHttpProxy(
                String reqId,
                String kind,
                String method,
                String targetUrl,
                String contentType,
                String headersOrAuth,
                String body
        ) {
            final String safeReqId = (reqId == null ? "" : reqId).replaceAll("[^a-zA-Z0-9_-]", "");
            if (safeReqId.isEmpty()) return;
            // WHY: Synchronous @JavascriptInterface network calls freeze WebView's JS main thread and
            // touch/scroll input for the entire HTTP roundtrip (measured 7.5s freeze on live feed translation).
            httpProxyExecutor.submit(() -> {
                String resJson;
                try {
                    if ("push".equals(kind)) {
                        resJson = proxyPushRequest(method, targetUrl, contentType, headersOrAuth, body);
                    } else {
                        resJson = proxyPost(targetUrl, contentType, headersOrAuth, body);
                    }
                } catch (Exception e) {
                    resJson = "{\"status\":502,\"error\":" + quoteJson(String.valueOf(e.getMessage())) + "}";
                } finally {
                    activeHttpProxyConns.remove(safeReqId);
                }
                emitAsyncHttpProxyResult(safeReqId, resJson);
            });
        }

        @JavascriptInterface
        public void cancelAsyncHttpProxy(String reqId) {
            final String safeReqId = (reqId == null ? "" : reqId).replaceAll("[^a-zA-Z0-9_-]", "");
            final HttpURLConnection conn = activeHttpProxyConns.remove(safeReqId);
            if (conn != null) {
                httpProxyExecutor.submit(conn::disconnect);
            }
        }

        @JavascriptInterface
        public String proxyPost(String targetUrl, String contentType, String authHeader, String body) {
            try {
                URL parsed = new URL(targetUrl);
                String host = parsed.getHost() == null ? "" : parsed.getHost().toLowerCase(Locale.US);
                if (!"https".equalsIgnoreCase(parsed.getProtocol()) || !ALLOWED_POST_HOSTS.contains(host)) {
                    return "{\"status\":403,\"error\":\"Forbidden POST proxy host\"}";
                }
                HttpURLConnection conn = (HttpURLConnection) parsed.openConnection();
                conn.setInstanceFollowRedirects(false);
                conn.setRequestMethod("POST");
                conn.setDoOutput(true);
                conn.setConnectTimeout(6000);
                conn.setReadTimeout(12000);
                // WHY: Google Translate endpoints aggressively 429 custom non-browser User-Agent strings.
                String ua = (host.endsWith("google.com") || host.endsWith("googleapis.com"))
                        ? "Mozilla/5.0 (Linux; Android 15; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"
                        : "HF-PaperPulse/3.7 (Android)";
                conn.setRequestProperty("User-Agent", ua);
                String safeCt = (contentType == null || contentType.isEmpty())
                        ? "application/json"
                        : contentType.replaceAll("[\\r\\n]+", "");
                conn.setRequestProperty("Content-Type", safeCt);
                if (authHeader != null && !authHeader.isEmpty()) {
                    conn.setRequestProperty("Authorization", authHeader.replaceAll("[\\r\\n]+", ""));
                }
                byte[] outBytes = (body == null ? "" : body).getBytes(StandardCharsets.UTF_8);
                try (OutputStream os = conn.getOutputStream()) {
                    os.write(outBytes);
                }
                int status = conn.getResponseCode();
                InputStream is = (status >= 400) ? conn.getErrorStream() : conn.getInputStream();
                ByteArrayOutputStream baos = new ByteArrayOutputStream();
                if (is != null) {
                    // WHY: Unwrap gzip if server forces compressed response; buffer raw bytes before UTF-8 decode
                    // so multi-byte CJK characters crossing 4KB read boundaries never corrupt into U+FFFD.
                    String ce = conn.getContentEncoding();
                    PushbackInputStream pb = new PushbackInputStream(is, 2);
                    byte[] magic = new byte[2];
                    int readMagic = pb.read(magic);
                    boolean isGzip = (ce != null && ce.toLowerCase(Locale.US).contains("gzip"))
                            || (readMagic == 2 && (magic[0] & 0xff) == 0x1f && (magic[1] & 0xff) == 0x8b);
                    if (readMagic > 0) {
                        pb.unread(magic, 0, readMagic);
                    }
                    InputStream effective = isGzip ? new GZIPInputStream(pb) : pb;
                    byte[] buf = new byte[4096];
                    int total = 0;
                    int n;
                    while ((n = effective.read(buf)) != -1) {
                        int toWrite = Math.min(n, 2 * 1024 * 1024 - total);
                        if (toWrite <= 0) break;
                        baos.write(buf, 0, toWrite);
                        total += toWrite;
                        if (total >= 2 * 1024 * 1024) break;
                    }
                    effective.close();
                }
                conn.disconnect();
                String respBody = new String(baos.toByteArray(), StandardCharsets.UTF_8);
                return "{\"status\":" + status + ",\"body\":" + quoteJson(respBody) + "}";
            } catch (Exception e) {
                Log.e(TAG, "proxyPost failed for " + targetUrl, e);
                return "{\"status\":502,\"error\":" + quoteJson(String.valueOf(e.getMessage())) + "}";
            }
        }

        private String quoteJson(String s) {
            if (s == null) return "\"\"";
            StringBuilder sb = new StringBuilder("\"");
            for (int i = 0; i < s.length(); i++) {
                char c = s.charAt(i);
                switch (c) {
                    case '"': sb.append("\\\""); break;
                    case '\\': sb.append("\\\\"); break;
                    case '\b': sb.append("\\b"); break;
                    case '\f': sb.append("\\f"); break;
                    case '\n': sb.append("\\n"); break;
                    case '\r': sb.append("\\r"); break;
                    case '\t': sb.append("\\t"); break;
                    default:
                        if (c < 0x20) {
                            sb.append(String.format(Locale.US, "\\u%04x", (int) c));
                        } else {
                            sb.append(c);
                        }
                }
            }
            sb.append('"');
            return sb.toString();
        }

        @JavascriptInterface
        public boolean openInAppMirror(String initialUrl, String tabsJson, String copyQuery) {
            if (initialUrl == null || !isPublicHttpsFeedUrl(initialUrl)) {
                return false;
            }
            openMirrorOverlay(initialUrl, tabsJson, copyQuery);
            return true;
        }

        @JavascriptInterface
        public void closeInAppMirror() {
            closeMirrorOverlay();
        }

        @JavascriptInterface
        public String saveFile(String rawFilename, String mime, String content) {
            String safeName = (rawFilename == null ? "export.txt" : rawFilename)
                    .replaceAll("[^a-zA-Z0-9._\\-\\u4e00-\\u9fa5]", "_");
            if (safeName.isEmpty() || ".".equals(safeName) || "..".equals(safeName) || safeName.startsWith(".")) {
                safeName = "export.txt";
            }
            String lowerName = safeName.toLowerCase(Locale.US);
            if (!(lowerName.endsWith(".json") || lowerName.endsWith(".md") || lowerName.endsWith(".txt")
                    || lowerName.endsWith(".yaml") || lowerName.endsWith(".yml") || lowerName.endsWith(".csv")
                    || lowerName.endsWith(".bib"))) {
                safeName = safeName + ".txt";
            }
            String cleanMime = (mime == null || mime.isEmpty()) ? "text/plain" : mime.split(";")[0].trim();
            byte[] bytes = (content == null ? "" : content).getBytes(StandardCharsets.UTF_8);
            if (bytes.length > 16 * 1024 * 1024) {
                return "{\"ok\":false,\"error\":\"File exceeds 16MB export limit\"}";
            }

            try {
                String savedLocation;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    ContentResolver resolver = getContentResolver();
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.Downloads.DISPLAY_NAME, safeName);
                    values.put(MediaStore.Downloads.MIME_TYPE, cleanMime);
                    values.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/HFPaperPulse");
                    Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                    if (uri == null) {
                        throw new IOException("MediaStore insert returned null");
                    }
                    try (OutputStream out = resolver.openOutputStream(uri)) {
                        if (out == null) throw new IOException("openOutputStream returned null");
                        out.write(bytes);
                    }
                    savedLocation = "Download/HFPaperPulse/" + safeName;
                } else {
                    File dir = new File(getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), "HFPaperPulse");
                    if (!dir.exists()) dir.mkdirs();
                    File outFile = new File(dir, safeName);
                    try (FileOutputStream fos = new FileOutputStream(outFile)) {
                        fos.write(bytes);
                    }
                    savedLocation = outFile.getAbsolutePath();
                }

                final String toastMsg = "已保存：" + savedLocation;
                runOnUiThread(() -> Toast.makeText(MainActivity.this, toastMsg, Toast.LENGTH_SHORT).show());
                return savedLocation;
            } catch (Exception e) {
                Log.e(TAG, "saveFile failed", e);
                return "ERROR:" + e.getMessage();
            }
        }
    }

    @Override
    public boolean onKeyDown(int keyCode, KeyEvent event) {
        if (keyCode == KeyEvent.KEYCODE_BACK && mirrorOverlay != null && mirrorOverlay.getVisibility() == View.VISIBLE) {
            if (mirrorWebView != null && mirrorWebView.canGoBack()) {
                mirrorWebView.goBack();
            } else {
                closeMirrorOverlay();
            }
            return true;
        }
        if (keyCode == KeyEvent.KEYCODE_BACK && webView != null) {
            // Let open full-screen / half-screen overlays (e.g., Floating Chat, Skill Board) intercept Back first
            webView.evaluateJavascript(
                "(function(){try{return Boolean(window.__paperPulseHandleBack && window.__paperPulseHandleBack());}catch(e){return false;}})()",
                value -> {
                    if ("true".equals(value)) {
                        return;
                    }
                    if (webView != null && webView.canGoBack()) {
                        webView.goBack();
                    } else {
                        finish();
                    }
                }
            );
            return true;
        }
        return super.onKeyDown(keyCode, event);
    }

    @Override
    protected void onDestroy() {
        for (HttpURLConnection conn : activeLocalLlmConns.values()) {
            try {
                conn.disconnect();
            } catch (Exception ignored) {
            }
        }
        activeLocalLlmConns.clear();
        localLlmExecutor.shutdownNow();
        for (HttpURLConnection conn : activeHttpProxyConns.values()) {
            try {
                conn.disconnect();
            } catch (Exception ignored) {
            }
        }
        activeHttpProxyConns.clear();
        httpProxyExecutor.shutdownNow();
        if (mirrorWebView != null) {
            mirrorWebView.destroy();
        }
        if (webView != null) {
            webView.destroy();
        }
        super.onDestroy();
    }
}
