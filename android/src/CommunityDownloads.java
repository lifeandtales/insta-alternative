package com.lifeandtales.instaalternative;

import android.app.Activity;
import android.app.DownloadManager;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.webkit.WebView;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.util.Collections;
import org.json.JSONException;
import org.json.JSONObject;

/** User-requested downloads only, from this app's private media services. */
final class CommunityDownloads {
    static void register(Activity activity, WebView view, String appHost, String storageHost) {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) return;
        WebViewCompat.addWebMessageListener(view, "InstaCommunityDownloads", Collections.singleton("https://" + appHost),
            (web, message, origin, mainFrame, reply) -> {
                if (!mainFrame || !"https".equals(origin.getScheme()) || !appHost.equals(origin.getHost())) return;
                String id = "";
                try {
                    JSONObject request = new JSONObject(message.getData());
                    id = request.getString("id");
                    Uri uri = Uri.parse(request.getString("url"));
                    if (!"download".equals(request.optString("action")) || !allowed(uri, storageHost)) {
                        result(reply, id, false); return;
                    }
                    String name = request.optString("name", "community-media").replaceAll("[^a-zA-Z0-9._-]", "_");
                    if (name.isEmpty() || name.equals(".") || name.equals("..")) name = "community-media";
                    name = name.substring(0, Math.min(name.length(), 120));
                    DownloadManager.Request download = new DownloadManager.Request(uri).setTitle(name)
                        .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                    String mime = request.optString("mime");
                    if (mime.matches("(?:image/(?:jpeg|png|webp|gif)|video/(?:mp4|webm|quicktime))")) download.setMimeType(mime);
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) download.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name);
                    activity.getSystemService(DownloadManager.class).enqueue(download);
                    result(reply, id, true);
                } catch (JSONException | RuntimeException error) { result(reply, id, false); }
            });
    }

    private static boolean allowed(Uri uri, String storageHost) {
        if (!"https".equals(uri.getScheme()) || uri.getUserInfo() != null || (uri.getPort() != -1 && uri.getPort() != 443)) return false;
        String host = uri.getHost(), path = uri.getPath();
        if (path == null) return false;
        if (storageHost.equals(host)) return path.matches("/storage/v1/object/sign/(?:community-media|post-images)/[0-9a-f-]{36}/[0-9a-f-]{36}/media")
            && uri.getQueryParameter("token") != null;
        return ("lifeandtales-post-photos-156275915028-ap-southeast-2-an.s3.ap-southeast-2.amazonaws.com".equals(host)
            || "lifeandtales-post-videos-156275915028-ap-southeast-2-an.s3.ap-southeast-2.amazonaws.com".equals(host))
            && path.matches("/media/[0-9a-f-]{36}/[0-9a-f-]{36}")
            && uri.getQueryParameter("X-Amz-Signature") != null && uri.getQueryParameter("X-Amz-Credential") != null;
    }

    private static void result(JavaScriptReplyProxy reply, String id, boolean ok) {
        try { reply.postMessage(new JSONObject().put("id", id).put("ok", ok).toString()); }
        catch (JSONException | RuntimeException ignored) { /* The initiating page may already be closed. */ }
    }
}
