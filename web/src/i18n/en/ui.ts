// Shared components, client-side errors and the language picker.
export const ui = {
  dialog: {
    typeToConfirm: 'Type {text} to confirm.',
  },
  shell: {
    mainNav: 'Main',
    account: 'Account',
    accountSettings: 'Account settings',
    signOut: 'Sign out',
    more: 'More',
  },
  map: {
    label: 'Map',
  },
  password: {
    show: 'Show password',
    hide: 'Hide password',
  },
  notifications: {
    title: 'Notifications',
    iphoneHint: 'Add the app to your Home Screen to get notifications on iPhone.',
    unsupported: 'This browser cannot show notifications.',
    blocked: 'Notifications are blocked. Allow them for this app in your phone settings.',
    enabled: 'Notifications are on',
  },
  errors: {
    network: 'No connection to the server. Check your internet and try again.',
    server: 'The server had a problem. Please try again.',
    failed: 'Request failed.',
    download: 'Download failed.',
    /** A screen crashed. */
    crashed: 'This screen stopped working. The problem was reported.',
    startPage: 'Go to the start page',
  },
  language: {
    label: 'Language',
    choose: 'Choose language',
    hint: 'The app, messages and notifications use this language.',
  },
  /** Bar at the top while the app owner is inside someone's account. */
  opened: {
    banner: 'You are in {name}’s account.',
    logged: 'Changes are logged under your name.',
    leave: 'Back to console',
  },
  badge: {
    overflow: '99+',
  },
};
