import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.godshop.app',
  appName: 'Godshop',
  webDir: 'dist',
  server: {
    androidScheme: 'https'
  },
  android: {
    buildOptions: {
      keystorePath: undefined,
      keystoreAlias: undefined
    }
  },
  plugins: {
    LocalNotifications: {
      iconColor: '#10b981',
      sound: 'default'
    }
  }
};

export default config;
