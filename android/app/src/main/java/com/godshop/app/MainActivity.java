package com.godshop.app;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(BackupFileSaverPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
