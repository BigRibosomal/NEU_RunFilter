package com.neu.runfilter;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;

import java.util.LinkedHashSet;
import java.util.Set;

/** Provides access to private settings within the module. */
public class ConfProvider extends ContentProvider {

    public static final String PREF = "runfilter";
    public static final String KEY = "exclude";
    /** empty string = exclude nothing; "0" is also accepted as an explicit "none" marker */
    public static final String DEFAULT = "";

    /**
     * 只保留正整数 id 且去重；遇到 "0" 表示明确不排除任何点位；非法项/负数丢弃。
     * 放在无 libxposed 依赖的类中，供 ConfigActivity 与 Hook 共同调用。
     */
    public static String sanitize(String raw) {
        if (raw == null) return "";
        Set<String> ids = new LinkedHashSet<String>();
        for (String piece : raw.split(",")) {
            String s = piece.trim();
            if (s.isEmpty()) continue;
            if (!s.matches("^\\d+$")) continue;
            int n;
            try {
                n = Integer.parseInt(s);
            } catch (Throwable t) {
                continue;
            }
            if (n == 0) return "";
            if (n > 0) ids.add(String.valueOf(n));
        }
        StringBuilder sb = new StringBuilder();
        for (String id : ids) {
            if (sb.length() > 0) sb.append(',');
            sb.append(id);
        }
        return sb.toString();
    }

    @Override
    public boolean onCreate() {
        return true;
    }

    @Override
    public Bundle call(String method, String arg, Bundle extras) {
        Bundle b = new Bundle();
        if ("get".equals(method)) {
            b.putString(KEY, read());
        }
        return b;
    }

    private String read() {
        try {
            SharedPreferences sp = getContext().getSharedPreferences(PREF, 0);
            String v = sp.getString(KEY, DEFAULT);
            return v == null ? "" : v.trim();
        } catch (Throwable t) {
            return DEFAULT;
        }
    }

    @Override
    public Cursor query(Uri uri, String[] projection, String selection,
                        String[] selectionArgs, String sortOrder) {
        return null;
    }

    @Override
    public String getType(Uri uri) {
        return null;
    }

    @Override
    public Uri insert(Uri uri, ContentValues values) {
        return null;
    }

    @Override
    public int delete(Uri uri, String selection, String[] selectionArgs) {
        return 0;
    }

    @Override
    public int update(Uri uri, ContentValues values, String selection, String[] selectionArgs) {
        return 0;
    }
}
