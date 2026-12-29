package cn.stocktake.field;

import android.Manifest;
import android.app.*;
import android.content.*;
import android.content.pm.PackageManager;
import android.graphics.Insets;
import android.net.Uri;
import android.os.*;
import android.provider.MediaStore;
import android.provider.DocumentsContract;
import android.database.Cursor;
import org.json.*;
import android.view.*;
import android.webkit.*;
import android.widget.Toast;
import android.widget.FrameLayout;
import java.io.*;
import java.net.*;
import java.util.*;

public final class MainActivity extends Activity {
    private static final String HOST = "appassets.androidplatform.net";
    private static final String ORIGIN = "https://" + HOST;
    private final Map<String,Uri> incoming = new java.util.concurrent.ConcurrentHashMap<>();
    private final List<String> waiting = new ArrayList<>();
    private boolean pageReady;
    private WebView web;

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        receive(intent);
    }
    private void receive(Intent intent) {
        Set<Uri> files = new LinkedHashSet<>();
        String action = intent.getAction();
        if (Intent.ACTION_VIEW.equals(action)) files.add(intent.getData());
        else if (Intent.ACTION_SEND.equals(action) || Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            ClipData clips = intent.getClipData();
            if (clips != null) for (int i=0;i<clips.getItemCount();i++) files.add(clips.getItemAt(i).getUri());
            Object streams = intent.getExtras() == null ? null : intent.getExtras().get(Intent.EXTRA_STREAM);
            if (streams instanceof Uri) files.add((Uri)streams);
            if (streams instanceof List) for(Object item : (List<?>)streams) if(item instanceof Uri) files.add((Uri)item);
        } else return;
        for (Uri uri : files) {
            if (uri == null || !"content".equals(uri.getScheme()) || uri.getAuthority()==null || uri.getAuthority().contains("cn.stocktake.field")) continue;
            String id=UUID.randomUUID().toString(); incoming.put(id,uri); waiting.add(id);
        }
        if(waiting.isEmpty()) say("请分享 Excel 文件本身，或先保存到下载目录再导入。");
        deliver();
    }
    private void deliver() {
        if(!pageReady || waiting.isEmpty()) return;
        String ids=new org.json.JSONArray(waiting).toString();
        waiting.clear();
        web.evaluateJavascript("window.receiveStocktake("+ids+")",null);
    }
    private WebResourceResponse shared(String id) {
        Uri uri=incoming.remove(id);
        if(uri==null) return missing();
        String name=uri.getLastPathSegment();
        try {
            try(android.database.Cursor c=getContentResolver().query(uri,new String[]{"_display_name"},null,null,null)) {
                if(c!=null && c.moveToFirst() && !c.isNull(0)) name=c.getString(0);
            }
            InputStream data=getContentResolver().openInputStream(uri);
            if(data==null) return missing();
            return new WebResourceResponse("application/octet-stream",null,200,"OK",
                Collections.singletonMap("X-Filename",Uri.encode(name==null?"盘点表":name)),data);
        } catch(Exception e) { return missing(); }
    }
    private final Map<String, Uri> folderPhotos = new java.util.concurrent.ConcurrentHashMap<>();
    private static final int PICK_PHOTO_FOLDER = 12;
    private final java.util.concurrent.ExecutorService folderReader =
            java.util.concurrent.Executors.newSingleThreadExecutor();

    private void readPhotoFolder(Uri tree) {
        folderReader.execute(() -> {
            JSONArray files = new JSONArray();
            Map<String, Uri> selected = new HashMap<>();
            String error = "";
            try {
                String parent = DocumentsContract.getTreeDocumentId(tree);
                Uri children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, parent);
                String[] columns = {"document_id", "_display_name", "mime_type"};
                try (Cursor cursor = getContentResolver().query(children, columns, null, null, null)) {
                    if (cursor == null) throw new IOException();
                    while (cursor.moveToNext()) {
                        String mime = cursor.getString(2);
                        String name = cursor.getString(1);
                        if (name == null || mime == null || !mime.startsWith("image/")) continue;
                        String key = UUID.randomUUID().toString();
                        selected.put(key, DocumentsContract.buildDocumentUriUsingTree(tree, cursor.getString(0)));
                        files.put(new JSONObject().put("name", name).put("id", key));
                    }
                }
            } catch (Exception e) { error = "无法读取照片文件夹，请重新选择"; }
            final String message = error;
            runOnUiThread(() -> {
                if (isDestroyed()) return;
                folderPhotos.clear();
                if (message.isEmpty()) folderPhotos.putAll(selected);
                web.evaluateJavascript("window.receivePhotoFolder(" + files + "," + JSONObject.quote(message) + ")", null);
            });
        });
    }

    private WebResourceResponse folderPhoto(String id) {
        Uri photo = folderPhotos.get(id);
        if (photo == null) return missing();
        try {
            InputStream stream = getContentResolver().openInputStream(photo);
            if (stream != null) return new WebResourceResponse("application/octet-stream", null, stream);
        } catch (Exception ignored) {}
        return missing();
    }

    private DownloadWriter writer;
    private ValueCallback<Uri[]> chooser;
    private Uri capture;
    private static final int PICK = 10, LOCATION = 11;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        web = new WebView(this);
        web.setBackgroundColor(0xffeef2f7);
        FrameLayout frame = new FrameLayout(this);
        frame.setBackgroundColor(0xff17427a);
        frame.addView(web);
        if (Build.VERSION.SDK_INT >= 35) {
            frame.setOnApplyWindowInsetsListener((v, insets) -> {
                Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout() | WindowInsets.Type.ime());
                v.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return WindowInsets.CONSUMED;
            });
        }
        setContentView(frame);
        getWindow().setStatusBarColor(0xff17427a);
        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setGeolocationEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        writer = new DownloadWriter(this);
        web.addJavascriptInterface(writer, "StocktakeFiles");
        web.addJavascriptInterface(new Object() {
            @JavascriptInterface public void ready() { runOnUiThread(() -> { pageReady=true; deliver(); }); }
            @JavascriptInterface public boolean granted() { return locationGranted(); }
            @JavascriptInterface public void request() {
                runOnUiThread(() -> requestPermissions(new String[]{Manifest.permission.ACCESS_COARSE_LOCATION,
                        Manifest.permission.ACCESS_FINE_LOCATION}, LOCATION));
            }
        }, "StocktakeLocation");
        web.addJavascriptInterface(new Object() {
            @JavascriptInterface public void pick() {
                runOnUiThread(() -> {
                    try { startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE), PICK_PHOTO_FOLDER); }
                    catch (ActivityNotFoundException e) {
                        web.evaluateJavascript("window.receivePhotoFolder([], '设备未提供文件夹选择器')", null);
                    }
                });
            }
            @JavascriptInterface public void clear() { folderPhotos.clear(); }
        }, "StocktakePhotoFolders");
        web.setWebViewClient(new WebViewClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebView v, WebResourceRequest r) {
                Uri u = r.getUrl();
                if (!local(u) || !"GET".equals(r.getMethod())) return missing();
                String path = u.getPath();
                if (path != null && path.startsWith("/shared/")) return shared(path.substring(8));
                if (path != null && path.startsWith("/folder-photo/")) return folderPhoto(path.substring(14));
                if ("/address".equals(path)) return address(u);
                if (path == null || !path.matches("/[a-zA-Z0-9_.-]+")) return missing();
                String name = path.substring(1);
                try {
                    String type = name.endsWith(".html") ? "text/html" : name.endsWith(".js") ? "text/javascript" :
                            name.endsWith(".png") ? "image/png" : name.endsWith(".webmanifest") ? "application/manifest+json" : "application/octet-stream";
                    return new WebResourceResponse(type, null, getAssets().open(name));
                } catch (IOException e) { return missing(); }
            }
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
                Uri u = r.getUrl();
                if (local(u) && "/index.html".equals(u.getPath())) return false;
                if (r.isForMainFrame() && "https".equals(u.getScheme()) &&
                    Arrays.asList("uri.amap.com","api.map.baidu.com","www.google.com").contains(u.getHost())) {
                    try { startActivity(new Intent(Intent.ACTION_VIEW, u)); }
                    catch (ActivityNotFoundException e) { say("没有可打开地图的应用"); }
                }
                return true;
            }
        });
        web.setWebChromeClient(new WebChromeClient() {
            @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> result, FileChooserParams params) {
                if (chooser != null) chooser.onReceiveValue(null);
                chooser = result;
                capture = null;
                try {
                    Intent intent;
                    if (params.isCaptureEnabled()) {
                        capture = CaptureProvider.create(MainActivity.this);
                        intent = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
                        intent.putExtra(MediaStore.EXTRA_OUTPUT, capture);
                        intent.setClipData(ClipData.newRawUri("photo", capture));
                        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
                    } else {
                        intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                        intent.addCategory(Intent.CATEGORY_OPENABLE);
                        String accept = String.join(",", params.getAcceptTypes());
                        intent.setType(accept.contains("image") ? "image/*" : "*/*");
                        intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
                    }
                    startActivityForResult(intent, PICK);
                } catch (Exception e) { chooser.onReceiveValue(null); chooser = null; say("无法打开相机或文件选择器"); }
                return true;
            }
            @Override public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback callback) {
                callback.invoke(origin, local(Uri.parse(origin)) && locationGranted(), false);
            }
        });
        receive(getIntent());
        web.loadUrl(ORIGIN + "/index.html");
    }

    private static boolean local(Uri u) { return "https".equals(u.getScheme()) && HOST.equals(u.getAuthority()); }
    private static WebResourceResponse missing() {
        return new WebResourceResponse("text/plain","UTF-8",404,"Not Found",Collections.emptyMap(),new ByteArrayInputStream(new byte[0]));
    }
    private WebResourceResponse address(Uri u) {
        String target = u.getQueryParameter("url");
        if (target == null) return missing();
        Uri dest = Uri.parse(target);
        String route = dest.getAuthority() + dest.getPath();
        if (!"https".equals(dest.getScheme()) || !Arrays.asList("api.map.baidu.com/reverse_geocoding/v3/",
                "apis.map.qq.com/ws/geocoder/v1/", "maps.googleapis.com/maps/api/geocode/json",
                "nominatim.openstreetmap.org/reverse").contains(route)) return missing();
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(target).openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(6000); conn.setReadTimeout(7000);
            conn.setRequestProperty("User-Agent","FieldStocktake/25.1 (Android asset inventory)");
            if (conn.getResponseCode() != 200) return missing();
            try (InputStream in = conn.getInputStream(); ByteArrayOutputStream out = new ByteArrayOutputStream()) {
                byte[] buf = new byte[8192]; int count;
                while ((count = in.read(buf)) != -1) {
                    if (out.size() + count > 1048576) return missing();
                    out.write(buf,0,count);
                }
                return new WebResourceResponse("application/json","UTF-8",new ByteArrayInputStream(out.toByteArray()));
            }
        } catch (IOException e) { return missing(); }
        finally { if (conn != null) conn.disconnect(); }
    }
    private boolean locationGranted() {
        return checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED ||
                checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }
    @Override public void onRequestPermissionsResult(int code, String[] names, int[] grants) {
        super.onRequestPermissionsResult(code,names,grants);
        if (code == LOCATION) {
            web.evaluateJavascript("window.dispatchEvent(new Event('stocktake-location'))", null);
        }
    }
    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request,result,data);
        if (request == PICK_PHOTO_FOLDER) {
            if (result == RESULT_OK && data != null && data.getData() != null) readPhotoFolder(data.getData());
            else web.evaluateJavascript("window.receivePhotoFolder(null, '')", null);
            return;
        }
        if (request != PICK || chooser == null) return;
        ArrayList<Uri> selected = new ArrayList<>();
        if (result == RESULT_OK) {
            if (capture != null) selected.add(capture);
            else if (data != null && data.getClipData() != null) {
                ClipData clip = data.getClipData();
                for (int i=0; i<clip.getItemCount(); i++) addDocument(selected,clip.getItemAt(i).getUri());
            } else if (data != null) addDocument(selected,data.getData());
        }
        chooser.onReceiveValue(selected.isEmpty() ? null : selected.toArray(new Uri[0]));
        if (capture != null) revokeUriPermission(capture, Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
        chooser = null; capture = null;
    }
    private void addDocument(List<Uri> list, Uri uri) {
        if (uri != null && "content".equals(uri.getScheme()) && !"cn.stocktake.field.capture".equals(uri.getAuthority())) list.add(uri);
    }
    private void say(String msg) { Toast.makeText(this,msg,Toast.LENGTH_LONG).show(); }
    @Override public void onBackPressed() {
        web.evaluateJavascript("window.stocktakeBack && window.stocktakeBack()",value -> { if (!"true".equals(value)) super.onBackPressed(); });
    }
    @Override protected void onDestroy() {
        if (chooser != null) chooser.onReceiveValue(null);
        folderReader.shutdownNow();
        folderPhotos.clear();
        web.removeJavascriptInterface("StocktakeFiles");
        web.destroy(); writer.abort();
        super.onDestroy();
    }
}
