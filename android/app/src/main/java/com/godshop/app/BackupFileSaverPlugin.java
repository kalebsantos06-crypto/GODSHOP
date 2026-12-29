package com.godshop.app;

import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

@CapacitorPlugin(name = "BackupFileSaver")
public class BackupFileSaverPlugin extends Plugin {

    @PluginMethod
    public void saveWithFolderPicker(PluginCall call) {
        String fileName = call.getString("fileName", "backup_godshop.json");
        String content = call.getString("content");
        String contentBase64 = call.getString("contentBase64");
        String mimeType = call.getString("mimeType", "application/json");

        if ((content == null || content.isEmpty()) && (contentBase64 == null || contentBase64.isEmpty())) {
            call.reject("Backup content is required");
            return;
        }

        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType(mimeType != null && !mimeType.isEmpty() ? mimeType : "*/*");
        intent.putExtra(Intent.EXTRA_TITLE, fileName);
        intent.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);

        startActivityForResult(call, intent, "onSaveDocumentResult");
    }

    @ActivityCallback
    private void onSaveDocumentResult(PluginCall call, ActivityResult result) {
        if (call == null) return;

        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null || result.getData().getData() == null) {
            JSObject cancelled = new JSObject();
            cancelled.put("saved", false);
            cancelled.put("cancelled", true);
            call.resolve(cancelled);
            return;
        }

        Uri uri = result.getData().getData();
        String content = call.getString("content");
        String contentBase64 = call.getString("contentBase64");

        try (OutputStream os = getContext().getContentResolver().openOutputStream(uri, "wt")) {
            if (os == null) {
                call.reject("Could not open selected destination for writing");
                return;
            }
            byte[] bytes;
            if (contentBase64 != null && !contentBase64.isEmpty()) {
                bytes = Base64.decode(contentBase64, Base64.DEFAULT);
            } else {
                bytes = (content != null ? content : "").getBytes(StandardCharsets.UTF_8);
            }
            os.write(bytes);
            os.flush();

            JSObject res = new JSObject();
            res.put("saved", true);
            res.put("cancelled", false);
            res.put("uri", uri.toString());
            call.resolve(res);
        } catch (Exception e) {
            call.reject("Failed to write backup file: " + e.getLocalizedMessage());
        }
    }

    @PluginMethod
    public void shareToAllApps(PluginCall call) {
        String fileUriStr = call.getString("fileUri");
        String title = call.getString("title", "Salvar ou Compartilhar Backup");
        String mimeType = call.getString("mimeType", "*/*");

        if (fileUriStr == null || fileUriStr.isEmpty()) {
            call.reject("fileUri is required");
            return;
        }

        try {
            Uri parsed = Uri.parse(fileUriStr);
            Uri contentUri;
            if ("file".equalsIgnoreCase(parsed.getScheme())) {
                File file = new File(parsed.getPath());
                contentUri = FileProvider.getUriForFile(
                    getActivity(),
                    getContext().getPackageName() + ".fileprovider",
                    file
                );
            } else if ("content".equalsIgnoreCase(parsed.getScheme())) {
                contentUri = parsed;
            } else {
                File file = new File(fileUriStr);
                contentUri = FileProvider.getUriForFile(
                    getActivity(),
                    getContext().getPackageName() + ".fileprovider",
                    file
                );
            }

            Intent intent = new Intent(Intent.ACTION_SEND);
            intent.setType(mimeType != null && !mimeType.isEmpty() ? mimeType : "*/*");
            intent.putExtra(Intent.EXTRA_STREAM, contentUri);
            intent.putExtra(Intent.EXTRA_SUBJECT, title);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.JELLY_BEAN) {
                intent.setClipData(ClipData.newRawUri("", contentUri));
            }
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);

            Intent chooser = Intent.createChooser(intent, title);
            chooser.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivityForResult(call, chooser, "onShareResult");
        } catch (Exception e) {
            call.reject("Failed to open app chooser: " + e.getLocalizedMessage());
        }
    }

    @ActivityCallback
    private void onShareResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        JSObject res = new JSObject();
        res.put("completed", result.getResultCode() != Activity.RESULT_CANCELED);
        call.resolve(res);
    }
}
