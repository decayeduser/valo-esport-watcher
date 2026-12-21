package com.valounivr.app;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(ValoSyncPlugin.class);
        super.onCreate(savedInstanceState);
    }
}
