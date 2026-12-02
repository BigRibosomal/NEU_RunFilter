package com.neu.runfilter;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;

/** Provides access to private settings within the module. */
public class ConfProvider extends ContentProvider {

    public static final String PREF = "runfilter";
    public static final String KEY = "exclude";
    /** empty string = exclude nothing; "0" is also accepted as an explicit "none" marker */
    public static final String DEFAULT = "";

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
