# Do not let what a screen does by itself override what the person asked

Date: 2027-01-01

**What happened.** In the CI, a walk asked to leave the screen that waits for the browser, and ten seconds later the window was still on it. The pull request of that run did not touch the sign-in.

**Cause.** The screen opens the provider by itself once its code runs. Its links worked before that, since the screen comes drawn from the server: a click in between started a navigation and the automatic one cancelled it. The provider opens outside the window, so the window stayed where it was. Keeping the code of the page back makes it happen every time. An answer that the browser had come back did the same from the other end: arriving while the next screen was on its way, it took the person in.

**Since then.** The links of that screen are offered once it has opened the provider, and after the way out is clicked it takes the person nowhere else. The effects of the app and of its interface package were looked through: no other screen navigates by itself. A walk that clicks while the destination is kept back waits for the request to leave, not for the click, which lasts until the destination arrives; and it keeps the destination back before the screen loads, or the app may have brought it ahead of the click.

**Guarded by.** `apps/web/e2e/sign-in-from-the-desktop-app.spec.ts`, «asking to leave before the screen has its code leaves all the same» and «asking to leave holds also when the browser comes back right then», that fail with the code from before.
