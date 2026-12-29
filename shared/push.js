export const pushCategories = {
  bills: 'Bills and debt changes',
  payments: 'Payment updates',
  reminders: 'Payment review reminders',
  friends: 'Friend requests',
  settlements: 'Smart Offset and group settlements',
};
export const pushDefaults = {
  ...Object.fromEntries(Object.keys(pushCategories).map((key) => [key, true])),
  details: false,
};
