package cn.stocktake.field;

import android.content.*;
import android.database.*;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;
import java.io.*;
import java.util.UUID;

public final class CaptureProvider extends ContentProvider {
    static Uri create(Context context) throws IOException {
        File dir = new File(context.getCacheDir(), "capture");
        if (!dir.isDirectory() && !dir.mkdirs()) throw new IOException("无法创建拍照目录");
        File[] old = dir.listFiles();
        if (old != null) for (File f : old) {
            if (f.lastModified() < System.currentTimeMillis() - 86400000L) f.delete();
        }
        File f = new File(dir, UUID.randomUUID() + ".jpg");
        if (!f.createNewFile()) throw new IOException("无法创建照片");
        return Uri.parse("content://cn.stocktake.field.capture/" + f.getName());
    }
    private File file(Uri u) {
        String name = u.getLastPathSegment();
        if (name == null || !name.matches("[0-9a-f-]{36}\\.jpg")) throw new IllegalArgumentException();
        return new File(new File(getContext().getCacheDir(), "capture"), name);
    }
    public boolean onCreate() { return true; }
    public String getType(Uri u) { return "image/jpeg"; }
    public Cursor query(Uri u, String[] cols, String selection, String[] args, String order) {
        File f = file(u);
        if (cols == null) cols = new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE};
        MatrixCursor c = new MatrixCursor(cols);
        MatrixCursor.RowBuilder row = c.newRow();
        for (String col : cols) row.add(OpenableColumns.SIZE.equals(col) ? f.length() :
            OpenableColumns.DISPLAY_NAME.equals(col) ? f.getName() : null);
        return c;
    }
    public ParcelFileDescriptor openFile(Uri u, String mode) throws FileNotFoundException {
        return ParcelFileDescriptor.open(file(u), ParcelFileDescriptor.parseMode(mode));
    }
    public Uri insert(Uri u, ContentValues v) { throw new UnsupportedOperationException(); }
    public int update(Uri u, ContentValues v, String s, String[] a) { throw new UnsupportedOperationException(); }
    public int delete(Uri u, String s, String[] a) { throw new UnsupportedOperationException(); }
}
