package ir.nexusguide.zirnevis;

import android.content.Context;
import android.net.Uri;
import android.webkit.ValueCallback;
import android.webkit.WebView;
import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebChromeClient;

/** Capacitor's chrome client, plus a record of every URI the user picked (name + size → URI). */
public class PickTrackingChromeClient extends BridgeWebChromeClient {
    private final Context ctx;

    public PickTrackingChromeClient(Bridge bridge) {
        super(bridge);
        this.ctx = bridge.getContext().getApplicationContext();
    }

    @Override
    public boolean onShowFileChooser(WebView webView, final ValueCallback<Uri[]> filePathCallback, final FileChooserParams fileChooserParams) {
        ValueCallback<Uri[]> wrapped = uris -> {
            if (uris != null) {
                for (Uri u : uris) {
                    try { PickRegistry.add(ctx, u); } catch (Exception ignored) {}
                }
            }
            filePathCallback.onReceiveValue(uris);
        };
        return super.onShowFileChooser(webView, wrapped, fileChooserParams);
    }
}
