package com.lifeandtales.instaalternative;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.DownloadManager;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.ClipDescription;
import android.content.ClipData;
import android.os.ResultReceiver;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.ext.SdkExtensions;
import android.provider.MediaStore;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputConnection;
import android.view.inputmethod.InputConnectionWrapper;
import android.view.inputmethod.InputContentInfo;
import android.util.Base64;
import org.json.JSONObject;
import java.io.InputStream;
import java.io.ByteArrayOutputStream;
import android.webkit.PermissionRequest;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import java.io.IOException;
import java.util.ArrayList;
import java.util.List;
import java.util.Collections;
import java.util.LinkedHashSet;

public class MainActivity extends Activity {
    private static final String ASSET_HOST = "appassets.androidplatform.net";
    private static final String STORAGE_HOST = "nbmxfsadqflsjlibxqor.supabase.co";
    private static final int PICK_FILES = 1;
    private static final int MEDIA_PERMISSION = 2;
    private static final int PAGE_BACKGROUND = Color.rgb(248, 245, 241);
    private static final long STARTUP_TIMEOUT_MS = 5000;
    private WebView web;
    private StoryDownloads storyDownloads;
    private View startupSplash;
    private final Runnable startupTimeout = this::dismissStartupSplash;
    private ValueCallback<Uri[]> fileResult;
    private PermissionRequest mediaRequest;
    private boolean liveImmersive;

    private void setLiveImmersive(boolean enabled) {
        liveImmersive = enabled;
        if (Build.VERSION.SDK_INT >= 30) {
            WindowInsetsController controller = getWindow().getInsetsController();
            if (controller == null) return;
            if (enabled) {
                controller.hide(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
                controller.setSystemBarsBehavior(WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE);
            } else controller.show(WindowInsets.Type.statusBars() | WindowInsets.Type.navigationBars());
        } else {
            int flags = View.SYSTEM_UI_FLAG_LAYOUT_STABLE | View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN
                | View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION;
            if (enabled) flags |= View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY;
            web.setSystemUiVisibility(flags);
        }
    }

    private boolean receiveKeyboardContent(InputContentInfo content, int flags) {
        if (content == null || !"content".equals(content.getContentUri().getScheme())) return false;
        final boolean permission = (flags & InputConnection.INPUT_CONTENT_GRANT_READ_URI_PERMISSION) != 0;
        // InputConnection callbacks may run off the UI thread. Never access WebView here.
        try { if (permission) content.requestPermission(); }
        catch (RuntimeException denied) { return false; }
        new Thread(() -> {
            try (InputStream input = getContentResolver().openInputStream(content.getContentUri());
                 ByteArrayOutputStream output = new ByteArrayOutputStream()) {
                if (input == null) throw new IOException("Missing keyboard content");
                byte[] buffer = new byte[8192];
                int count;
                while ((count = input.read(buffer)) != -1) {
                    if (output.size() + count > 10000000) throw new IOException("Sticker too large");
                    output.write(buffer, 0, count);
                }
                byte[] bytes = output.toByteArray();
                String mime = keyboardImageMime(bytes);
                if (mime == null) throw new IOException("Unsupported keyboard image");
                JSONObject detail = new JSONObject();
                detail.put("mime", mime);
                detail.put("base64", Base64.encodeToString(bytes, Base64.NO_WRAP));
                String dispatch = "window.dispatchEvent(new CustomEvent('android-chat-content',{detail:" + detail + "}))";
                runOnUiThread(() -> {
                    if (!isDestroyed() && isAssetOrigin(Uri.parse(web.getUrl()))) {
                        web.evaluateJavascript(dispatch, null);
                    }
                });
            } catch (Exception failure) {
                runOnUiThread(() -> {
                    if (!isDestroyed()) Toast.makeText(MainActivity.this,
                        "Could not open this sticker. Choose a GIF, WebP, PNG or JPEG up to 10 MB.", Toast.LENGTH_SHORT).show();
                });
            } finally {
                if (permission) {
                    try { content.releasePermission(); } catch (RuntimeException ignored) {}
                }
            }
        }, "keyboard-media").start();
        return true;
    }

    private static String keyboardImageMime(byte[] bytes) {
        if (bytes.length >= 6 && bytes[0] == 'G' && bytes[1] == 'I' && bytes[2] == 'F'
            && bytes[3] == '8' && (bytes[4] == '7' || bytes[4] == '9') && bytes[5] == 'a') return "image/gif";
        if (bytes.length >= 8 && (bytes[0] & 255) == 137 && bytes[1] == 'P' && bytes[2] == 'N'
            && bytes[3] == 'G' && bytes[4] == 13 && bytes[5] == 10 && bytes[6] == 26 && bytes[7] == 10) return "image/png";
        if (bytes.length >= 12 && bytes[0] == 'R' && bytes[1] == 'I' && bytes[2] == 'F' && bytes[3] == 'F'
            && bytes[8] == 'W' && bytes[9] == 'E' && bytes[10] == 'B' && bytes[11] == 'P') return "image/webp";
        if (bytes.length >= 3 && (bytes[0] & 255) == 255 && (bytes[1] & 255) == 216
            && (bytes[2] & 255) == 255) return "image/jpeg";
        return null;
    }

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setBackgroundDrawable(new ColorDrawable(PAGE_BACKGROUND));
        web = new WebView(this) {
            @Override
            public InputConnection onCreateInputConnection(EditorInfo editor) {
                InputConnection connection = super.onCreateInputConnection(editor);
                if (connection == null) return null;
                String[] types = new String[] { "image/*" };
                editor.contentMimeTypes = types;
                if (editor.extras == null) editor.extras = new Bundle();
                editor.extras.putStringArray("androidx.core.view.inputmethod.EditorInfoCompat.CONTENT_MIME_TYPES", types);
                editor.extras.putStringArray("android.support.v13.view.inputmethod.EditorInfoCompat.CONTENT_MIME_TYPES", types);
                return new InputConnectionWrapper(connection, false) {
                    @Override
                    public boolean commitContent(InputContentInfo content, int flags, Bundle options) {
                        return receiveKeyboardContent(content, flags);
                    }

                    @Override
                    public boolean performPrivateCommand(String action, Bundle data) {
                        String prefix;
                        if ("androidx.core.view.inputmethod.InputConnectionCompat.COMMIT_CONTENT".equals(action)) {
                            prefix = "androidx.core.view.inputmethod.InputConnectionCompat.";
                        } else if ("android.support.v13.view.inputmethod.InputConnectionCompat.COMMIT_CONTENT".equals(action)) {
                            prefix = "android.support.v13.view.inputmethod.InputConnectionCompat.";
                        } else return super.performPrivateCommand(action, data);
                        if (data == null) return false;
                        ResultReceiver receiver = null;
                        boolean accepted = false;
                        try {
                            receiver = data.getParcelable(prefix + "CONTENT_RESULT_RECEIVER");
                            Uri uri = data.getParcelable(prefix + "CONTENT_URI");
                            ClipDescription description = data.getParcelable(prefix + "CONTENT_DESCRIPTION");
                            Uri link = data.getParcelable(prefix + "CONTENT_LINK_URI");
                            if (uri != null && description != null) {
                                accepted = receiveKeyboardContent(new InputContentInfo(uri, description, link),
                                    data.getInt(prefix + "CONTENT_FLAGS"));
                            }
                        } catch (RuntimeException invalidContent) {
                            accepted = false;
                        } finally {
                            if (receiver != null) {
                                try { receiver.send(accepted ? 1 : 0, null); }
                                catch (RuntimeException ignored) {}
                            }
                        }
                        return accepted;
                    }
                };
            }
        };
        web.getSettings().setJavaScriptEnabled(true);
        web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setAllowFileAccess(false);
        web.getSettings().setAllowContentAccess(true);
        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (!isAssetOrigin(uri)) return null;
                String path = uri.getPath();
                if (path == null || path.equals("/")) path = "/index.html";
                try {
                    WebResourceResponse response = new WebResourceResponse(contentType(path), "UTF-8",
                        getAssets().open("web" + path));
                    if (path.equals("/index.html")) {
                        response.setResponseHeaders(Collections.singletonMap("Cache-Control", "no-store"));
                    }
                    return response;
                } catch (IOException missing) {
                    return new WebResourceResponse("text/plain", "UTF-8", 404,
                        "Not Found", Collections.emptyMap(), null);
                }
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (!request.isForMainFrame() || isAssetOrigin(uri)) return false;
                if (isChatDownload(uri)) {
                    queueChatDownload(uri);
                    return true;
                }
                String scheme = uri.getScheme();
                if ("https".equals(scheme) || "http".equals(scheme) || "tel".equals(scheme)) {
                    try { startActivity(new Intent(Intent.ACTION_VIEW, uri)); }
                    catch (ActivityNotFoundException ignored) {}
                }
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (fileResult != null) fileResult.onReceiveValue(null);
                fileResult = callback;
                String[] types = PickerMimeTypes.normalize(params.getAcceptTypes());
                boolean multiple = params.getMode() == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE;
                if (PickerMimeTypes.isVisualMedia(types)) {
                    showGallery(types, multiple);
                } else {
                    String[] visualTypes = PickerMimeTypes.selectVisualMedia(types);
                    if (visualTypes.length == 0) showDocuments(types, multiple);
                    else new AlertDialog.Builder(MainActivity.this)
                            .setTitle("Choose a source")
                            .setItems(new String[]{"Gallery", "Files"}, (dialog, choice) -> {
                                if (fileResult != callback) return;
                                if (choice == 0) showGallery(visualTypes, multiple);
                                else showDocuments(types, multiple);
                            })
                            .setOnCancelListener(dialog -> {
                                if (fileResult == callback) cancelFilePicker();
                            })
                            .show();
                }
                return true;
            }

            @Override
            public void onPermissionRequest(PermissionRequest request) {
                if (!isAssetOrigin(request.getOrigin()) || mediaRequest != null) {
                    request.deny();
                    return;
                }
                List<String> permissions = new ArrayList<>();
                for (String resource : request.getResources()) {
                    String permission = nativePermission(resource);
                    if (permission != null && checkSelfPermission(permission) != PackageManager.PERMISSION_GRANTED
                        && !permissions.contains(permission)) permissions.add(permission);
                }
                if (permissions.isEmpty()) {
                    finishMediaRequest(request);
                } else {
                    mediaRequest = request;
                    requestPermissions(permissions.toArray(new String[0]), MEDIA_PERMISSION);
                }
            }

            @Override
            public void onPermissionRequestCanceled(PermissionRequest request) {
                if (mediaRequest == request) mediaRequest = null;
            }
        });
        web.setDownloadListener((url, userAgent, disposition, mimeType, length) -> {
            Uri uri = Uri.parse(url);
            if (isChatDownload(uri)) queueChatDownload(uri);
        });
        ReelDownloads.register(this, web, ASSET_HOST, STORAGE_HOST);
        CommunityDownloads.register(this, web, ASSET_HOST, STORAGE_HOST);
        storyDownloads = StoryDownloads.register(this, web, ASSET_HOST);
        configureWebView(web);
        // The activity has a light native shell, so pass the system's choice to Home explicitly.
        if ("/".equals(getStartPath()) && WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            int nightMode = getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK;
            String theme = nightMode == Configuration.UI_MODE_NIGHT_YES ? "dark" : "light";
            WebViewCompat.addDocumentStartJavaScript(web, "window.instaAndroidTheme = '" + theme + "';",
                Collections.singleton("https://" + ASSET_HOST));
        }
        web.setBackgroundColor(PAGE_BACKGROUND);
        FrameLayout content = new FrameLayout(this);
        content.addView(web, new FrameLayout.LayoutParams(-1, -1));
        if ("/".equals(getStartPath()) && WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)) {
            web.getSettings().setMediaPlaybackRequiresUserGesture(false);
            showStartupSplash(content);
            WebViewCompat.addWebMessageListener(web, "InstaStartup", Collections.singleton("https://" + ASSET_HOST),
                (view, message, origin, mainFrame, reply) -> {
                    if (!mainFrame || !isAssetOrigin(origin)) return;
                    if ("live:enter".equals(message.getData())) { setLiveImmersive(true); return; }
                    if ("live:exit".equals(message.getData())) { setLiveImmersive(false); return; }
                    if (!"ready".equals(message.getData()) || startupSplash == null) return;
                    view.postVisualStateCallback(0, new WebView.VisualStateCallback() {
                        @Override public void onComplete(long requestId) { dismissStartupSplash(); }
                    });
                });
        }
        setContentView(content);
        if (state == null || web.restoreState(state) == null) web.loadUrl("https://" + ASSET_HOST + getStartPath());
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private void showStartupSplash(FrameLayout content) {
        LinearLayout splash = new LinearLayout(this);
        splash.setOrientation(LinearLayout.VERTICAL);
        splash.setGravity(Gravity.CENTER);
        splash.setBackgroundColor(PAGE_BACKGROUND);
        splash.setClickable(true);
        ImageView logo = new ImageView(this);
        logo.setImageDrawable(getApplicationInfo().loadIcon(getPackageManager()));
        splash.addView(logo, new LinearLayout.LayoutParams(dp(88), dp(88)));
        TextView name = new TextView(this);
        name.setText(getApplicationInfo().loadLabel(getPackageManager()));
        name.setTextSize(20);
        name.setTextColor(Color.rgb(27, 22, 48));
        LinearLayout.LayoutParams nameLayout = new LinearLayout.LayoutParams(-2, -2);
        nameLayout.topMargin = dp(12);
        splash.addView(name, nameLayout);
        startupSplash = splash;
        web.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        content.addView(splash, new FrameLayout.LayoutParams(-1, -1));
        splash.postDelayed(startupTimeout, STARTUP_TIMEOUT_MS);
    }

    private void dismissStartupSplash() {
        if (startupSplash == null) return;
        View splash = startupSplash;
        startupSplash = null;
        splash.removeCallbacks(startupTimeout);
        splash.setVisibility(View.GONE);
        web.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_AUTO);
    }

    protected String getStartPath() { return "/"; }

    protected void configureWebView(WebView view) {}

    private static boolean isAssetOrigin(Uri uri) {
        return "https".equals(uri.getScheme()) && ASSET_HOST.equals(uri.getHost())
            && (uri.getPort() == -1 || uri.getPort() == 443);
    }

    private static boolean isChatDownload(Uri uri) {
        return "https".equals(uri.getScheme()) && STORAGE_HOST.equals(uri.getHost())
            && (uri.getPort() == -1 || uri.getPort() == 443)
            && uri.getPath() != null && (uri.getPath().startsWith("/storage/v1/object/sign/chat-attachments/") || uri.getPath().startsWith("/storage/v1/object/sign/community-media/"))
            && uri.getQueryParameter("download") != null && uri.getQueryParameter("token") != null;
    }

    private void queueChatDownload(Uri uri) {
        String name = uri.getQueryParameter("download").replaceAll("[\\p{Cntrl}/\\\\]", "_").trim();
        if (name.isEmpty() || name.equals(".") || name.equals("..")) name = "Chat attachment";
        try {
            DownloadManager.Request request = new DownloadManager.Request(uri)
                .setTitle(name)
                .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name);
            }
            getSystemService(DownloadManager.class).enqueue(request);
        } catch (RuntimeException failure) {
            Toast.makeText(this, "Could not start this download.", Toast.LENGTH_SHORT).show();
        }
    }

    private static String contentType(String path) {
        if (path.endsWith(".js")) return "text/javascript";
        if (path.endsWith(".css")) return "text/css";
        if (path.endsWith(".html")) return "text/html";
        if (path.endsWith(".json")) return "application/json";
        if (path.endsWith(".svg")) return "image/svg+xml";
        return "application/octet-stream";
    }

    private static String nativePermission(String resource) {
        if (PermissionRequest.RESOURCE_AUDIO_CAPTURE.equals(resource)) return Manifest.permission.RECORD_AUDIO;
        if (PermissionRequest.RESOURCE_VIDEO_CAPTURE.equals(resource)) return Manifest.permission.CAMERA;
        return null;
    }

    private void finishMediaRequest(PermissionRequest request) {
        List<String> granted = new ArrayList<>();
        for (String resource : request.getResources()) {
            String permission = nativePermission(resource);
            if (permission != null && checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED) granted.add(resource);
        }
        if (granted.isEmpty()) request.deny();
        else request.grant(granted.toArray(new String[0]));
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (code == MEDIA_PERMISSION && mediaRequest != null) {
            finishMediaRequest(mediaRequest);
            mediaRequest = null;
        }
    }

    @Override
    protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        if (code == PICK_FILES && fileResult != null) {
            ValueCallback<Uri[]> callback = fileResult;
            fileResult = null;
            Uri[] files = selectedFiles(result, data);
            callback.onReceiveValue(files);
            if (result == RESULT_OK && files == null) {
                Toast.makeText(this, "No readable file was returned. Open Gallery again and select a file.", Toast.LENGTH_LONG).show();
            }
        }
    }

    private void showGallery(String[] types, boolean multiple) {
        if (Build.VERSION.SDK_INT >= 33 ||
            (Build.VERSION.SDK_INT >= 30 && SdkExtensions.getExtensionVersion(30) >= 2)) {
            Intent gallery = new Intent(MediaStore.ACTION_PICK_IMAGES);
            String galleryType = PickerMimeTypes.visualMediaType(types);
            if (galleryType != null) gallery.setType(galleryType);
            if (multiple) gallery.putExtra(MediaStore.EXTRA_PICK_IMAGES_MAX, MediaStore.getPickImagesMaxLimit());
            if (launchFilePicker(gallery)) return;
        }
        Intent media = new Intent(Intent.ACTION_GET_CONTENT);
        configureFilePicker(media, types, multiple);
        if (!launchFilePicker(media)) showDocuments(types, multiple);
    }

    private void showDocuments(String[] types, boolean multiple) {
        Intent picker = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        configureFilePicker(picker, types, multiple);
        picker.addFlags(Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
        if (!launchFilePicker(picker)) {
            cancelFilePicker();
            Toast.makeText(this, "No file picker is available on this phone.", Toast.LENGTH_LONG).show();
        }
    }

    private void cancelFilePicker() {
        ValueCallback<Uri[]> callback = fileResult;
        fileResult = null;
        if (callback != null) callback.onReceiveValue(null);
    }

    private static void configureFilePicker(Intent picker, String[] types, boolean multiple) {
        picker.addCategory(Intent.CATEGORY_OPENABLE);
        picker.setType(types.length == 1 ? types[0] : "*/*");
        if (types.length > 1) picker.putExtra(Intent.EXTRA_MIME_TYPES, types);
        picker.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, multiple);
        picker.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
    }

    private boolean launchFilePicker(Intent picker) {
        try {
            startActivityForResult(picker, PICK_FILES);
            return true;
        } catch (ActivityNotFoundException unavailable) {
            return false;
        }
    }

    private Uri[] selectedFiles(int result, Intent data) {
        if (result != RESULT_OK || data == null) return null;
        LinkedHashSet<Uri> files = new LinkedHashSet<>();
        ClipData selected = data.getClipData();
        if (selected != null) for (int i = 0; i < selected.getItemCount(); i++) {
            Uri uri = selected.getItemAt(i).getUri();
            if (uri != null && "content".equals(uri.getScheme())) files.add(uri);
        }
        Uri single = data.getData();
        if (single != null && "content".equals(single.getScheme())) files.add(single);
        if (files.isEmpty()) return null;
        if ((data.getFlags() & Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION) != 0) {
            for (Uri uri : files) try {
                getContentResolver().takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
            } catch (SecurityException unsupported) {
                // A temporary read grant is sufficient when a provider cannot persist it.
            }
        }
        return files.toArray(new Uri[0]);
    }

    @Override
    protected void onSaveInstanceState(Bundle state) {
        web.saveState(state);
        super.onSaveInstanceState(state);
    }

    @Override
    public void onBackPressed() {
        if (liveImmersive) {
            web.evaluateJavascript("window.dispatchEvent(new Event('android-back'))", null);
            return;
        }
        web.evaluateJavascript(
            "(() => { const drawer = document.querySelector('.app-shell.view-messages:not([hidden]) [data-chat-media-expand][aria-expanded=true]') || " +
            "document.querySelector('.app-shell.view-messages:not([hidden]) [data-close-chat-media]'); " +
            "if (!drawer) return false; drawer.click(); return true; })()",
            handled -> {
                if ("true".equals(handled)) return;
                if (web.canGoBack()) web.goBack();
                else super.onBackPressed();
            });
    }

    @Override
    protected void onDestroy() {
        setLiveImmersive(false);
        dismissStartupSplash();
        if (fileResult != null) fileResult.onReceiveValue(null);
        if (mediaRequest != null) mediaRequest.deny();
        if (storyDownloads != null) storyDownloads.close();
        web.destroy();
        super.onDestroy();
    }
}
