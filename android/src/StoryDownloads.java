package com.lifeandtales.instaalternative;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.webkit.WebView;
import androidx.webkit.JavaScriptReplyProxy;
import androidx.webkit.WebMessageCompat;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.io.IOException;
import java.io.OutputStream;
import java.util.Collections;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import org.json.JSONException;
import org.json.JSONObject;

final class StoryDownloads {
    private static final int CHUNK_SIZE = 1024 * 1024;
    private final Activity activity;
    private final ContentResolver resolver;
    private final ScheduledThreadPoolExecutor worker = new ScheduledThreadPoolExecutor(1);
    private Download pending;
    private ScheduledFuture<?> timeout;

    private static final class Download {
        final String id;
        final long size;
        final Uri uri;
        final OutputStream stream;
        long written;

        Download(String id, long size, Uri uri, OutputStream stream) {
            this.id = id;
            this.size = size;
            this.uri = uri;
            this.stream = stream;
        }
    }

    private StoryDownloads(Activity activity) {
        this.activity = activity;
        this.resolver = activity.getContentResolver();
        worker.setRemoveOnCancelPolicy(true);
    }

    static StoryDownloads register(Activity activity, WebView view, String appHost) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q
                || !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)
                || !WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_ARRAY_BUFFER)) return null;
        StoryDownloads downloads = new StoryDownloads(activity);
        WebViewCompat.addWebMessageListener(view, "InstaStoryDownloads", Collections.singleton("https://" + appHost),
                (web, message, origin, mainFrame, reply) -> {
                    if (!mainFrame || !"https".equals(origin.getScheme()) || !appHost.equals(origin.getHost())) return;
                    try {
                        downloads.worker.execute(() -> downloads.receive(message, reply));
                    } catch (RejectedExecutionException ignored) {
                        // The activity has already closed.
                    }
                });
        return downloads;
    }

    private void receive(WebMessageCompat message, JavaScriptReplyProxy reply) {
        String id = null;
        try {
            if (message.getType() == WebMessageCompat.TYPE_ARRAY_BUFFER) {
                if (pending == null) return;
                id = pending.id;
                byte[] chunk = message.getArrayBuffer();
                if (chunk.length == 0 || chunk.length > CHUNK_SIZE
                        || chunk.length > pending.size - pending.written) throw new IOException("Invalid file chunk");
                pending.stream.write(chunk);
                pending.written += chunk.length;
                refreshTimeout();
            } else {
                JSONObject request = new JSONObject(message.getData());
                id = request.getString("id");
                if (!id.matches("[0-9a-f-]{36}")) return;
                String action = request.getString("action");
                if ("begin".equals(action)) {
                    if (pending != null) {
                        send(reply, id, false);
                        return;
                    }
                    begin(id, request);
                    refreshTimeout();
                } else {
                    if (pending == null || !id.equals(pending.id)) {
                        send(reply, id, false);
                        return;
                    }
                    if ("cancel".equals(action)) {
                        discard();
                        return;
                    }
                    if (!"finish".equals(action) || pending.written != pending.size) throw new IOException("Incomplete download");
                    pending.stream.close();
                    ContentValues values = new ContentValues();
                    values.put(MediaStore.MediaColumns.IS_PENDING, 0);
                    if (resolver.update(pending.uri, values, null, null) != 1) throw new IOException("Could not publish Story");
                    pending = null;
                    cancelTimeout();
                }
            }
            send(reply, id, true);
        } catch (IOException | JSONException | RuntimeException failure) {
            if (pending != null && pending.id.equals(id)) discard();
            if (id != null) send(reply, id, false);
        }
    }

    private void begin(String id, JSONObject request) throws IOException, JSONException {
        String mime = request.getString("mime");
        String extension;
        Uri collection;
        String directory;
        switch (mime) {
            case "image/png":
                extension = "png";
                collection = MediaStore.Images.Media.EXTERNAL_CONTENT_URI;
                directory = Environment.DIRECTORY_PICTURES;
                break;
            case "video/mp4":
            case "video/webm":
                extension = mime.substring(6);
                collection = MediaStore.Video.Media.EXTERNAL_CONTENT_URI;
                directory = Environment.DIRECTORY_MOVIES;
                break;
            default:
                throw new IOException("Unsupported Story format");
        }
        String name = request.getString("name");
        long size = request.getLong("size");
        if (!name.matches("insta-story-[0-9]{1,16}\\." + extension) || size <= 0) throw new IOException("Invalid Story file");

        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
        values.put(MediaStore.MediaColumns.MIME_TYPE, mime);
        values.put(MediaStore.MediaColumns.RELATIVE_PATH, directory + "/Insta Alternative");
        values.put(MediaStore.MediaColumns.IS_PENDING, 1);
        Uri uri = resolver.insert(collection, values);
        if (uri == null) throw new IOException("Could not create Story file");
        try {
            OutputStream stream = resolver.openOutputStream(uri);
            if (stream == null) throw new IOException("Could not open Story file");
            pending = new Download(id, size, uri, stream);
        } catch (IOException | RuntimeException failure) {
            resolver.delete(uri, null, null);
            throw failure;
        }
    }

    private void refreshTimeout() {
        cancelTimeout();
        timeout = worker.schedule(this::discard, 45, TimeUnit.SECONDS);
    }

    private void cancelTimeout() {
        if (timeout != null) timeout.cancel(false);
        timeout = null;
    }

    private void discard() {
        cancelTimeout();
        if (pending == null) return;
        Download abandoned = pending;
        pending = null;
        try { abandoned.stream.close(); } catch (IOException | RuntimeException ignored) {}
        try { resolver.delete(abandoned.uri, null, null); } catch (RuntimeException ignored) {}
    }

    private void send(JavaScriptReplyProxy reply, String id, boolean ok) {
        activity.runOnUiThread(() -> {
            try { reply.postMessage(id + (ok ? ":ok" : ":error")); } catch (RuntimeException ignored) {}
        });
    }

    void close() {
        worker.execute(this::discard);
        worker.shutdown();
    }
}
