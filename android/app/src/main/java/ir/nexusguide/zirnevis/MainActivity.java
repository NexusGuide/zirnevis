package ir.nexusguide.zirnevis;

import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.JSObject;
import com.getcapacitor.WebViewListener;
import ir.nexusguide.zirnevis.bg.BgJobService;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(NativeOcrPlugin.class);
        registerPlugin(ZfBgPlugin.class);
        registerPlugin(ZfVaultPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        try {
            // remembers which content:// URI the WebView file picker returned, so the native OCR can read the same video
            getBridge().getWebView().setWebChromeClient(new PickTrackingChromeClient(getBridge()));
        } catch (Exception ignored) {}
        try {
            getBridge().addWebViewListener(new RendererWatch());
        } catch (Exception ignored) {}
        handleShare(getIntent());
        handleOpen(getIntent());
    }

    /* The WebView's renderer can die: killed for memory while a big video is decoded or burned in, or a crash.
       Without a handler the whole app goes down with it. Here the dead WebView is dropped and the activity is built
       again (new WebView, the page reloads); work in progress was checkpointed, and the new page says how to resume. */
    private final class RendererWatch extends WebViewListener {
        @Override
        public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
            boolean crashed = Build.VERSION.SDK_INT >= 26 && detail != null && detail.didCrash();
            boolean job = ZfBgPlugin.isJobActive();
            String title = BgJobService.Companion.getTitle();
            Log.w("zirnevis", "WebView renderer gone (crashed=" + crashed + ", job=" + job + ")");
            ZfBgPlugin.rendererGone(crashed);
            if (job) {
                BgJobService.Companion.post(MainActivity.this, true, "«" + (title == null || title.isEmpty() ? "کار" : title) + "» متوقف شد",
                    "صفحهٔ برنامه " + (crashed ? "از کار افتاد" : "به‌خاطر کمبود حافظه بسته شد") + " و دوباره باز می‌شود. پیشرفت ذخیره شده؛ «ادامه از جای قطع‌شده» را بزنید.", "create");
            }
            BgJobService.Companion.stop(MainActivity.this, 500);
            try {
                if (view.getParent() instanceof android.view.ViewGroup) ((android.view.ViewGroup) view.getParent()).removeView(view);
            } catch (Exception ignored) {}
            runOnUiThread(() -> {
                try { recreate(); } catch (Exception e) { finish(); }
            });
            return true; /* handled: the app process lives on */
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        handleShare(intent);
        handleOpen(intent);
    }

    /* a long job keeps running when the app goes to the background or the screen turns off:
       the foreground service keeps the process alive, and here the WebView's JS timers are kept running */
    @Override
    public void onPause() {
        super.onPause();
        keepWebAlive();
    }

    @Override
    public void onStop() {
        super.onStop();
        keepWebAlive();
    }

    private void keepWebAlive() {
        if (!ZfBgPlugin.isJobActive()) return;
        try {
            WebView w = getBridge().getWebView();
            w.onResume();
            w.resumeTimers();
        } catch (Exception ignored) {}
    }

    private void handleShare(Intent intent) {
        try {
            JSObject o = ShareIntake.fromIntent(this, intent);
            if (o != null) NativeOcrPlugin.deliverShare(o);
        } catch (Exception ignored) {}
    }

    /* a completion / error notification was tapped */
    private void handleOpen(Intent intent) {
        try {
            if (intent == null || !intent.hasExtra(BgJobService.EXTRA_PAGE)) return;
            String page = intent.getStringExtra(BgJobService.EXTRA_PAGE);
            intent.removeExtra(BgJobService.EXTRA_PAGE);
            ZfBgPlugin.deliverOpen(page == null ? "" : page);
        } catch (Exception ignored) {}
    }
}
