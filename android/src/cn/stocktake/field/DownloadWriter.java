package cn.stocktake.field;

import android.content.*;
import android.net.Uri;
import android.provider.MediaStore;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import java.io.*;

public final class DownloadWriter {
    private final ContentResolver resolver;
    private Uri pending;
    private OutputStream stream;
    private long expected, written;

    DownloadWriter(Context context) { resolver = context.getContentResolver(); }

    @JavascriptInterface public synchronized boolean begin(String name, long size) {
        if (pending != null || name == null || name.contains("/") || name.contains("\\") ||
                !(name.endsWith(".zip") || name.endsWith(".xlsx")) || size < 0) return false;
        try {
            ContentValues values = new ContentValues();
            values.put(MediaStore.Downloads.DISPLAY_NAME, name);
            values.put(MediaStore.Downloads.MIME_TYPE, name.endsWith(".zip") ? "application/zip" :
                    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
            values.put(MediaStore.Downloads.RELATIVE_PATH, "Download/现场盘点助手");
            values.put(MediaStore.Downloads.IS_PENDING, 1);
            pending = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (pending == null) return false;
            stream = resolver.openOutputStream(pending);
            if (stream == null) throw new IOException();
            expected = size;
            written = 0;
            return true;
        } catch (Exception e) { abort(); return false; }
    }

    @JavascriptInterface public synchronized boolean append(String chunk) {
        try {
            if (stream == null || chunk.length() > 262144) throw new IOException();
            byte[] bytes = Base64.decode(chunk, Base64.NO_WRAP);
            if (written + bytes.length > expected) throw new IOException();
            stream.write(bytes);
            written += bytes.length;
            return true;
        } catch (Exception e) { abort(); return false; }
    }

    @JavascriptInterface public synchronized boolean finish() {
        try {
            if (stream == null || written != expected) throw new IOException();
            stream.close(); stream = null;
            ContentValues v = new ContentValues();
            v.put(MediaStore.Downloads.IS_PENDING, 0);
            if (resolver.update(pending, v, null, null) != 1) throw new IOException();
            pending = null;
            return true;
        } catch (Exception e) { abort(); return false; }
    }

    @JavascriptInterface public synchronized void abort() {
        if (stream != null) try { stream.close(); } catch (IOException ignored) {}
        stream = null;
        if (pending != null) try { resolver.delete(pending, null, null); } catch (RuntimeException ignored) {}
        pending = null;
    }
}
