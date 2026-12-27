// "Enter account": the app owner can work in anyone's account as that person would. The account is part of the
// address (/as/12/…), so every browser tab has its own, and reloading or going back just works. Each request says
// whose account it is for; the server decides whether that is allowed (openedAccount in server/src/auth/sessions.ts).

const match = /^\/as\/([1-9]\d*)(?=\/|$)/.exec(window.location.pathname);

/** The account the owner opened in this tab; null in a person's own app. Never changes while the page is open. */
export const openedAccountId: number | null = match ? Number(match[1]) : null;

/** Address this tab's app starts at, for the router. */
export const appBase = match?.[0] ?? '/';

export const openedAccountHeader: Record<string, string> = openedAccountId === null ? {} : { 'x-act-as': String(openedAccountId) };

/** Address that opens someone's account. Entering and leaving load the page anew, so nothing of one account stays in the other. */
export const enterAccountHref = (userId: number) => `/as/${userId}`;

/** Back to the owner console, to the page of the person whose account was open. */
export const leaveAccountHref = `/dev/people/${openedAccountId}`;
