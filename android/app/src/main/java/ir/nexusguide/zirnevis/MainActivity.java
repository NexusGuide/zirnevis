package ir.nexusguide.zirnevis;

import android.content.Intent;
import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.JSObject;

public class MainActivity extends BridgeActivity {

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(NativeOcrPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        try {
            // remembers which content:// URI the WebView file picker returned, so the native OCR can read the same video
            getBridge().getWebView().setWebChromeClient(new PickTrackingChromeClient(getBridge()));
        } catch (Exception ignored) {}
        handleShare(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        handleShare(intent);
    }

    private void handleShare(Intent intent) {
        try {
            JSObject o = ShareIntake.fromIntent(this, intent);
            if (o != null) NativeOcrPlugin.deliverShare(o);
        } catch (Exception ignored) {}
    }
}
