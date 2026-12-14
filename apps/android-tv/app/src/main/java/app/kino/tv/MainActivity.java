package app.kino.tv;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/**
 * Kino for Android TV: the Kino web app in a full-screen WebView.
 *
 * The first launch asks for the server's address and checks that Kino answers
 * there. After that the app opens straight into Kino, which sees "KinoTV" in
 * the user agent and turns on its TV mode: the remote's arrows move between
 * items, OK selects, and Back is handed to the page (closing a menu or going
 * back a page) before it leaves the app.
 */
public class MainActivity extends Activity {
    private static final String PREFS = "kino";
    private static final String SERVER = "server";

    private final Handler main = new Handler(Looper.getMainLooper());
    private FrameLayout root;
    private Splash splash;
    private WebView web;
    private View fullscreen;
    private WebChromeClient.CustomViewCallback fullscreenCallback;
    private String server;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        // The app's screens go in `root`; the launch animation plays above them while Kino loads.
        FrameLayout frame = new FrameLayout(this);
        root = new FrameLayout(this);
        root.setBackgroundColor(color(R.color.background));
        frame.addView(root, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        if (state == null) {
            splash = new Splash(this);
            frame.addView(splash, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            splash.play(() -> {
                splash = null;
                // Focus goes to the screen underneath once the splash has gone.
                View focus = web != null && root.indexOfChild(web) >= 0 ? web : root.getFocusedChild();
                if (focus != null) focus.requestFocus();
            });
        }
        setContentView(frame);
        if (Build.VERSION.SDK_INT >= 33) {
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(android.window.OnBackInvokedDispatcher.PRIORITY_DEFAULT, this::back);
        }
        server = prefs().getString(SERVER, null);
        if (server == null) showSetup(null);
        else showKino(state);
    }

    // ---- Kino -------------------------------------------------------------------------------

    @SuppressLint({"SetJavaScriptEnabled", "JavascriptInterface"})
    private void showKino(Bundle state) {
        root.removeAllViews();
        web = new WebView(this);
        web.setBackgroundColor(color(R.color.background));
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setSupportZoom(false);
        settings.setUserAgentString(settings.getUserAgentString() + " KinoTV/" + BuildConfigVersion.NAME);
        CookieManager.getInstance().setAcceptCookie(true);
        web.addJavascriptInterface(new Bridge(), "KinoTV");
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri url = request.getUrl();
                if (sameServer(url)) return false;
                // Other sites (an online trailer, a TMDB page) open in the TV's browser if it has one.
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, url));
                } catch (Exception ignored) {
                    // No browser on this TV: stay in Kino.
                }
                return true;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) showOffline();
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                CookieManager.getInstance().flush();
                // A moment for Kino to draw its first screen before the splash opens onto it.
                main.postDelayed(MainActivity.this::splashReady, 350);
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onShowCustomView(View view, CustomViewCallback callback) {
                hideFullscreen();
                fullscreen = view;
                fullscreenCallback = callback;
                root.addView(view, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
                web.setVisibility(View.GONE);
            }

            @Override
            public void onHideCustomView() {
                hideFullscreen();
            }

            @Override
            public Bitmap getDefaultVideoPoster() {
                // No grey play icon over videos before they start.
                return Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888);
            }
        });
        root.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        if (state == null || web.restoreState(state) == null) web.loadUrl(server + "/");
        web.requestFocus();
    }

    private void splashReady() {
        if (splash != null) splash.ready();
    }

    private boolean sameServer(Uri url) {
        Uri home = Uri.parse(server);
        return url.getScheme() != null && url.getScheme().equals(home.getScheme())
                && url.getHost() != null && url.getHost().equalsIgnoreCase(home.getHost())
                && url.getPort() == home.getPort();
    }

    private void hideFullscreen() {
        if (fullscreen == null) return;
        root.removeView(fullscreen);
        fullscreen = null;
        if (fullscreenCallback != null) fullscreenCallback.onCustomViewHidden();
        fullscreenCallback = null;
        if (web != null) {
            web.setVisibility(View.VISIBLE);
            web.requestFocus();
        }
    }

    /** What the page can ask of the app. */
    private class Bridge {
        /** Keeps the TV from dimming while something plays. */
        @JavascriptInterface
        public void keepAwake(boolean awake) {
            main.post(() -> {
                if (awake) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                else getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            });
        }

        /** Back to the setup screen, from Kino's settings. */
        @JavascriptInterface
        public void changeServer() {
            main.post(() -> showSetup(server));
        }

        @JavascriptInterface
        public String server() {
            return server;
        }

        @JavascriptInterface
        public String version() {
            return BuildConfigVersion.NAME;
        }
    }

    // ---- Back ----------------------------------------------------------------------------

    /**
     * The remote's Back button. Kino closes whatever is open or goes back a page
     * (window.kinoBack returns true); on Home it returns false and the app closes.
     */
    private void back() {
        if (splash != null) {
            splash.ready();
            return;
        }
        if (fullscreen != null) {
            hideFullscreen();
            return;
        }
        if (web == null || web.getVisibility() != View.VISIBLE || web.getParent() == null) {
            if (server != null && web != null && root.indexOfChild(web) < 0) showKino(null);
            else finish();
            return;
        }
        web.evaluateJavascript("typeof window.kinoBack === 'function' ? String(window.kinoBack()) : 'none'", result -> {
            String answer = result == null ? "" : result.replace("\"", "");
            if (answer.equals("true")) return;
            if (answer.equals("none") && web.canGoBack()) web.goBack();
            else finish();
        });
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        // Android 12 and older; newer versions use the callback registered in onCreate.
        back();
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        // The Menu button, where a remote has one, opens Kino's settings.
        if (event.getKeyCode() == KeyEvent.KEYCODE_MENU && event.getAction() == KeyEvent.ACTION_UP && web != null && root.indexOfChild(web) >= 0) {
            web.loadUrl(server + "/settings");
            return true;
        }
        return super.dispatchKeyEvent(event);
    }

    // ---- Setup -------------------------------------------------------------------------------

    private void showSetup(String current) {
        root.removeAllViews();
        if (web != null) {
            web.destroy();
            web = null;
        }
        LinearLayout box = column();

        TextView title = text(getString(R.string.setup_title), 34, R.color.text);
        title.setTypeface(title.getTypeface(), android.graphics.Typeface.BOLD);
        box.addView(title);
        TextView hint = text(getString(R.string.setup_hint), 20, R.color.muted);
        hint.setPadding(0, dp(12), 0, dp(28));
        box.addView(hint);

        EditText field = new EditText(this);
        field.setSingleLine(true);
        field.setHint(R.string.setup_field);
        field.setTextSize(TypedValue.COMPLEX_UNIT_SP, 26);
        field.setTextColor(color(R.color.text));
        field.setHintTextColor(color(R.color.muted));
        field.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        field.setImeOptions(EditorInfo.IME_ACTION_GO);
        // On a TV the keyboard covers half the screen: it opens only when OK is pressed on the field.
        field.setShowSoftInputOnFocus(false);
        field.setOnClickListener(view -> {
            InputMethodManager keyboard = getSystemService(InputMethodManager.class);
            if (keyboard != null) keyboard.showSoftInput(view, InputMethodManager.SHOW_IMPLICIT);
        });
        if (current != null) field.setText(current.replaceFirst("^http://", ""));
        box.addView(field, new LinearLayout.LayoutParams(dp(640), ViewGroup.LayoutParams.WRAP_CONTENT));

        TextView status = text("", 20, R.color.muted);
        status.setPadding(0, dp(16), 0, dp(16));
        box.addView(status);

        Button connect = new Button(this);
        connect.setText(R.string.setup_connect);
        connect.setTextSize(TypedValue.COMPLEX_UNIT_SP, 22);
        connect.setBackgroundColor(color(R.color.accent));
        connect.setTextColor(color(R.color.background));
        connect.setPadding(dp(36), dp(14), dp(36), dp(14));
        box.addView(connect, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        Runnable go = () -> check(field.getText().toString(), status, connect);
        connect.setOnClickListener(view -> go.run());
        connect.setOnFocusChangeListener((view, focused) -> view.setAlpha(focused ? 1f : 0.7f));
        connect.setAlpha(0.7f);
        field.setOnEditorActionListener((view, action, event) -> {
            go.run();
            return true;
        });

        root.addView(box, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        field.requestFocus();
        splashReady();
    }

    /** Turns what was typed into a base address: "192.168.1.8:8092" becomes "http://192.168.1.8:8092". */
    static String normalize(String typed) {
        String address = typed.trim();
        if (address.isEmpty()) return null;
        if (!address.matches("(?i)^https?://.*")) address = "http://" + address;
        while (address.endsWith("/")) address = address.substring(0, address.length() - 1);
        Uri parsed = Uri.parse(address);
        if (parsed.getHost() == null || parsed.getHost().isEmpty()) return null;
        return parsed.getScheme().toLowerCase() + "://" + parsed.getEncodedAuthority();
    }

    private void check(String typed, TextView status, Button connect) {
        String address = normalize(typed);
        if (address == null) return;
        hideKeyboard();
        status.setText(R.string.setup_checking);
        connect.setEnabled(false);
        new Thread(() -> {
            int problem = 0;
            HttpURLConnection connection = null;
            try {
                connection = (HttpURLConnection) new URL(address + "/api/status").openConnection();
                connection.setConnectTimeout(6000);
                connection.setReadTimeout(6000);
                String body;
                try (InputStream in = connection.getInputStream()) {
                    body = readStart(in, 64 * 1024);
                }
                // Kino's status answer always says whether it still needs setting up.
                if (!body.contains("\"needsSetup\"")) problem = R.string.setup_not_kino;
            } catch (Throwable error) {
                // Anything at all, so a failed check is a message on screen and never a crash.
                problem = R.string.setup_no_server;
            } finally {
                if (connection != null) connection.disconnect();
            }
            int result = problem;
            main.post(() -> {
                connect.setEnabled(true);
                if (result != 0) {
                    status.setText(result);
                    return;
                }
                server = address;
                prefs().edit().putString(SERVER, address).apply();
                showKino(null);
            });
        }).start();
    }

    /**
     * Up to `limit` bytes from the start of a stream, as text. (InputStream.readNBytes would do this,
     * but it only exists from Android 13, and calling it on an older TV crashed the app.)
     */
    static String readStart(InputStream in, int limit) throws java.io.IOException {
        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
        byte[] chunk = new byte[8192];
        int read;
        while (out.size() < limit && (read = in.read(chunk, 0, Math.min(chunk.length, limit - out.size()))) != -1) {
            out.write(chunk, 0, read);
        }
        return new String(out.toByteArray(), StandardCharsets.UTF_8);
    }

    // ---- Offline -------------------------------------------------------------------------------

    private void showOffline() {
        if (web != null) root.removeView(web);
        root.removeAllViews();
        LinearLayout box = column();
        TextView title = text(getString(R.string.offline_title), 34, R.color.text);
        title.setTypeface(title.getTypeface(), android.graphics.Typeface.BOLD);
        box.addView(title);
        TextView where = text(server, 20, R.color.muted);
        where.setPadding(0, dp(12), 0, dp(28));
        box.addView(where);

        LinearLayout buttons = new LinearLayout(this);
        buttons.setOrientation(LinearLayout.HORIZONTAL);
        Button retry = button(getString(R.string.offline_retry), true);
        retry.setOnClickListener(view -> showKino(null));
        Button change = button(getString(R.string.offline_change), false);
        change.setOnClickListener(view -> showSetup(server));
        buttons.addView(retry);
        LinearLayout.LayoutParams gap = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        gap.leftMargin = dp(20);
        buttons.addView(change, gap);
        box.addView(buttons);

        root.addView(box, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        retry.requestFocus();
        splashReady();
    }

    // ---- Lifecycle -----------------------------------------------------------------------------

    @Override
    protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        if (web != null) web.saveState(state);
    }

    @Override
    protected void onPause() {
        super.onPause();
        CookieManager.getInstance().flush();
        if (web != null) web.onPause();
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (web != null) web.onResume();
    }

    @Override
    protected void onDestroy() {
        if (web != null) web.destroy();
        super.onDestroy();
    }

    // ---- Small helpers -------------------------------------------------------------------------

    private SharedPreferences prefs() {
        return getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private int color(int id) {
        return getResources().getColor(id, getTheme());
    }

    private int dp(int value) {
        return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value, getResources().getDisplayMetrics()));
    }

    private LinearLayout column() {
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setGravity(Gravity.CENTER_VERTICAL | Gravity.START);
        box.setPadding(dp(96), dp(48), dp(96), dp(48));
        box.setBackgroundColor(color(R.color.background));
        return box;
    }

    private TextView text(String value, int sp, int colorId) {
        TextView view = new TextView(this);
        view.setText(value);
        view.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
        view.setTextColor(color(colorId));
        return view;
    }

    private Button button(String label, boolean primary) {
        Button button = new Button(this);
        button.setText(label);
        button.setTextSize(TypedValue.COMPLEX_UNIT_SP, 22);
        button.setBackgroundColor(primary ? color(R.color.accent) : color(R.color.surface));
        button.setTextColor(primary ? color(R.color.background) : color(R.color.text));
        button.setPadding(dp(36), dp(14), dp(36), dp(14));
        button.setAlpha(0.7f);
        button.setOnFocusChangeListener((view, focused) -> view.setAlpha(focused ? 1f : 0.7f));
        return button;
    }

    private void hideKeyboard() {
        View focus = getCurrentFocus();
        if (focus == null) return;
        InputMethodManager input = (InputMethodManager) getSystemService(Context.INPUT_METHOD_SERVICE);
        if (input != null) input.hideSoftInputFromWindow(focus.getWindowToken(), 0);
        focus.clearFocus();
    }
}
