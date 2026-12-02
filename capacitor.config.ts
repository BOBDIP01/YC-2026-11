export interface CapacitorConfig {
  appId: string;
  appName: string;
  webDir: string;
  zoomEnabled?: boolean;
  server?: Record<string, any>;
  plugins?: Record<string, any>;
  ios?: Record<string, any>;
  android?: Record<string, any>;
}

const config: CapacitorConfig = {
  appId: 'com.youconnect.app',
  appName: 'YouConnect',
  webDir: 'dist',
  zoomEnabled: true,
  server: {
    androidScheme: 'https',
    iosScheme: 'capacitor',
    cleartext: false,
    allowNavigation: ['youconnect.app', '*.youconnect.app', '*.firebaseapp.com'],
  },
  plugins: {
    SplashScreen: {
      launchShowDuration: 1500,
      launchAutoHide: true,
      backgroundColor: '#090D16',
      androidSplashResourceName: 'splash',
      androidScaleType: 'CENTER_CROP',
      showSpinner: false,
    },
    CapacitorNfc: {
      keepSessionAlive: false,
    },
  },
  ios: {
    zoomEnabled: true,
    contentInset: 'never',
    backgroundColor: '#090D16',
    initialFocus: false,
    preferredContentMode: 'mobile',
    webContentsDebuggingEnabled: true,
    infoPlist: {
      ITSAppUsesNonExemptEncryption: false,
      NSAppTransportSecurity: {
        NSAllowsLocalNetworking: true,
      },
      NSCameraUsageDescription:
        'YouConnect uses the camera to scan QR business cards, capture identity documents, and take live biometric selfies for optional KYC verification.',
      NSPhotoLibraryUsageDescription:
        'YouConnect accesses your photo library so you can upload profile headshots, company logos, and creative portfolio images to your digital business cards.',
      NSPhotoLibraryAddUsageDescription:
        'YouConnect saves exported QR codes and digital business card passes to your photo library.',
      NFCReaderUsageDescription:
        'YouConnect uses NFC to read and write NDEF vCard and Universal Link records on physical NFC business cards.',
      'com.apple.developer.nfc.readersession.iso7816.select-identifiers': [
        'D2760000850101',
        'D2760000850100',
      ],
    },
  },
  android: {
    zoomEnabled: true,
    allowMixedContent: false,
    captureInput: true,
    buildOptions: {
      keystorePath: 'release-key.keystore',
      keystoreAlias: 'youconnect',
    },
    permissions: [
      'android.permission.NFC',
      'android.permission.CAMERA',
      'android.permission.INTERNET',
      'com.android.vending.BILLING',
    ],
  },
};

export default config;
