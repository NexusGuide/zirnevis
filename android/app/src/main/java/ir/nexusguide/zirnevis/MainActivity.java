package ir.nexusguide.zirnevis;

import android.content.Intent;
import android.os.Bundle;
import android.webkit.WebView;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.JSObject;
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
        handleShare(getIntent());
        handleOpen(getIntent());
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
