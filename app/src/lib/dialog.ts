// Alert.alert is a no-op on react-native-web, so dialogs go through here:
// native → Alert, web → window.alert / window.confirm.
import { Alert, Platform } from 'react-native';

type BrowserDialogs = { alert(message: string): void; confirm(message: string): boolean };

function browser(): BrowserDialogs {
  return globalThis as unknown as BrowserDialogs;
}

function join(title: string, message?: string): string {
  return message ? `${title}\n\n${message}` : title;
}

export function notify(title: string, message?: string): void {
  if (Platform.OS === 'web') {
    browser().alert(join(title, message));
    return;
  }
  Alert.alert(title, message);
}

export function confirmAction(options: {
  title: string;
  message?: string;
  confirmText: string;
  cancelText?: string;
  destructive?: boolean;
}): Promise<boolean> {
  if (Platform.OS === 'web') {
    return Promise.resolve(browser().confirm(join(options.title, options.message)));
  }
  return new Promise((resolve) => {
    Alert.alert(
      options.title,
      options.message,
      [
        { text: options.cancelText ?? 'Cancel', style: 'cancel', onPress: () => resolve(false) },
        {
          text: options.confirmText,
          style: options.destructive ? 'destructive' : 'default',
          onPress: () => resolve(true),
        },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
}
