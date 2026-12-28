# Run your own Mini Calendar

[한국어](SELF_HOSTING.ko.md)

This guide sets up a complete copy of Mini Calendar on your own free accounts: the calendar itself, sync between devices, Google sign-in and share links. Your copy uses nothing that belongs to the original site, and the original developer cannot see your data.

Everything is done in the browser. You do not need to install anything or write code.

> [!CAUTION]
> **1. A new fork still points to the original developer's server.** The file `server.json` holds the original addresses. Empty it ([step 2](#2-disconnect-from-the-original-server)) **before** you turn on publishing.
>
> **2. Never put a secret into your repository.** A fork is public, and so is every old version of every file in it. Only the three values in `server.json` belong there. See [the list](#which-values-are-secret).

**Contents**

- [Before you start](#before-you-start)
- Part 1, the calendar: [1. Fork](#1-fork-the-repository) · [2. Disconnect](#2-disconnect-from-the-original-server) · [3. Publish](#3-publish-your-calendar)
- Part 2, sync and sharing: [4. Supabase](#4-create-your-supabase-project) · [5. Database](#5-set-up-the-database) · [6. Google](#6-prepare-google-sign-in) · [7. Sign-in settings](#7-set-up-sign-in-in-supabase) · [8. Turnstile](#8-create-a-turnstile-widget) · [9. Connect](#9-connect-the-app-to-your-server) · [10. Your details](#10-replace-the-original-operators-details) · [11. Check](#11-check-that-everything-works) · [12. CAPTCHA](#12-turn-on-captcha)
- Later: [Who can do what](#who-can-do-what) · [Updates](#get-updates-from-the-original) · [Free plan limits](#free-plan-limits) · [If a secret leaks](#if-a-secret-leaks) · [Troubleshooting](#troubleshooting)

## Before you start

You need four free accounts:

| Account | What it does |
| --- | --- |
| [GitHub](https://github.com/signup) | Keeps the code and serves the web page |
| [Supabase](https://supabase.com/dashboard) | Database, sign-in and live updates |
| [Google Cloud](https://console.cloud.google.com/) | "Continue with Google" |
| [Cloudflare](https://dash.cloudflare.com/sign-up) | Turnstile, which keeps bots away from share links |

None of the steps needs a paid plan. If a page asks for a payment method, you have picked a paid plan or a trial: go back.

If you only want a calendar on one device, do steps 1 to 3 with just the GitHub account and stop there.

### Names used in this guide

Replace these wherever they appear.

| In this guide | Replace with |
| --- | --- |
| `YOUR-ID` | Your GitHub user name in lower case |
| `calendar` | The name of your repository, if you changed it when forking. Upper and lower case matter here |
| `PROJECT-ID` | The ID of your Supabase project: the 20 letters in `https://PROJECT-ID.supabase.co` |

Your calendar will be at `https://YOUR-ID.github.io/calendar/`.

### Which values are secret

| Value | Looks like | Where it goes |
| --- | --- | --- |
| Supabase project URL | `https://PROJECT-ID.supabase.co` | `server.json` (public) |
| Supabase **Publishable key** | `sb_publishable_…` | `server.json` (public) |
| Turnstile **Site key** | `0x4…`, 24 characters | `server.json` (public) |
| Google **Client ID** | `….apps.googleusercontent.com` | Supabase only (not secret, but the app does not need it) |
| Supabase **Secret key** | `sb_secret_…` | 🔒 Nowhere. The app never uses it |
| Supabase `service_role` key | `eyJ…` | 🔒 Nowhere. The app never uses it |
| Supabase database password | | 🔒 Your password manager |
| Google **Client secret** | `GOCSPX-…` | 🔒 Supabase only |
| Turnstile **Secret key** | `0x4…`, longer than the site key | 🔒 Supabase only |

🔒 means: not in the repository, not in an Issue, not in a chat or a screenshot. The email addresses of the people you allow and your exported calendars (`calendar-….json`) do not belong in the repository either.

The build stops if a wrong kind of key is in `server.json`. **That does not protect the key**: once it is committed, anybody can read it. In that case go to [If a secret leaks](#if-a-secret-leaks).

---

# Part 1. The calendar

## 1. Fork the repository

1. Optional, but recommended: in GitHub's [email settings](https://github.com/settings/emails), turn on **Keep my email addresses private**. Otherwise your address can become visible in the changes you make.
2. Open [github.com/Kimtona/calendar](https://github.com/Kimtona/calendar) and choose **Fork** at the top right.
3. Keep the name `calendar` and choose **Create fork**.

You now have `github.com/YOUR-ID/calendar`. **Do everything from here on in your fork**, not in the original.

## 2. Disconnect from the original server

1. In your fork, open `server.json` and choose the pencil icon.
2. Replace the whole content with this:

   ```json
   {
     "url": "",
     "publishableKey": "",
     "turnstileSiteKey": ""
   }
   ```

3. Choose **Commit changes**.

With empty values the app has no server at all: no sign-in, no sync, no sharing, and no connection to anywhere. Events stay in the browser.

## 3. Publish your calendar

1. **Settings → Pages → Build and deployment → Source**: choose **GitHub Actions**.
2. Open the **Actions** tab. GitHub [turns workflows off in new forks](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#workflows-in-forked-repositories), so confirm there that you want to enable them.
3. On the left choose **Deploy**, then **Run workflow → Run workflow**.
4. Wait for the green check mark and open `https://YOUR-ID.github.io/calendar/`.

From now on, every change you commit to `main` is published by itself.

**Check that you are disconnected.** Open the palette menu at the bottom right. It must show **Import JSON** and **Export JSON**, but not **Cloud sync**. If **Cloud sync** is there, your page still uses the original server: repeat step 2.

---

# Part 2. Sync and sharing

## 4. Create your Supabase project

1. Open the [Supabase dashboard](https://supabase.com/dashboard) and create an organization with the **Free** plan if you have none.
2. Choose **New project** and fill in:
   - **Name**: anything
   - **Database password**: let Supabase generate one and save it in your password manager. The app never needs it.
   - **Region**: one near you
   - Leave **Enable Data API** on, because the app needs it. The other options can stay as they are.
3. When the project is ready, choose **Connect** at the top and note the project URL. The part before `.supabase.co` is your `PROJECT-ID`.

## 5. Set up the database

The database rules are in three SQL files. You run each of them once, in this order.

1. In your fork, open [`supabase/migrations`](../supabase/migrations) and then the first file, `20261227000000_sync_and_sharing.sql`. Copy all of it with the copy icon (**Copy raw file**).
2. In your Supabase project, open the [**SQL Editor**](https://supabase.com/dashboard/project/_/sql/new), paste it and choose **Run**. If the editor warns about deleting data, you can continue: the script contains clean-up rules, and your database is still empty.

   It worked if the result is a single number under `schedule`. Do not run the file again. A second run stops with `relation "cloud_users" already exists` and changes nothing.

3. Do the same with the second file, `20261228000000_selections.sql`, and the third, `20261228120000_several_modes.sql`, each in a new query. Both worked if the result is **Success. No rows returned**.
4. Open a new query and run this check. Every row must say `true`.

   ```sql
   select 'Tables are locked' as "check",
          count(*) = 7 and bool_and(relrowsecurity) and not bool_or(
            has_table_privilege('anon', oid, 'select, insert, update, delete') or
            has_table_privilege('authenticated', oid, 'select, insert, update, delete')) as ok
   from pg_class
   where oid in ('private.cloud_users'::regclass, 'public.calendars'::regclass, 'public.events'::regclass,
                 'public.share_links'::regclass, 'public.members'::regclass, 'public.applied_ops'::regclass,
                 'public.selected_events'::regclass)
   union all
   select 'Sign-up check is installed',
          has_function_privilege('supabase_auth_admin', 'public.check_new_user(jsonb)', 'execute')
   union all
   select 'Clean-up runs every day',
          exists (select 1 from cron.job where jobname = 'clean-up-calendars' and active)
   union all
   select 'All files were run',
          to_regprocedure('private.picked_events(public.share_links)') is not null;
   ```

5. Allow your own Google account. Write the address in lower case, and run it here only: it does not belong in your repository.

   ```sql
   insert into private.cloud_users (email) values ('you@gmail.com');
   ```

   Only accounts in this list can sign in and store calendars. Add a line for each person you want to allow. They all share your free quota.

## 6. Prepare Google sign-in

In the [Google Cloud console](https://console.cloud.google.com/auth/overview), create a new project and open **Google Auth Platform**.

1. **Get started**:
   - **App name**: a name of your own, such as `My Calendar`
   - **User support email**: people who sign in can see this address
   - **Audience**: **External**
   - **Contact information**: your email address
2. **Data Access → Add or remove scopes**: select `openid`, `…/auth/userinfo.email` and `…/auth/userinfo.profile`, then save. Nothing else is needed, and no access to Google Calendar.
3. **Clients → Create client → Web application**:
   - **Authorized JavaScript origins**: `https://YOUR-ID.github.io` (without `/calendar/`)
   - **Authorized redirect URIs**: `https://PROJECT-ID.supabase.co/auth/v1/callback`
4. Copy the **Client ID** and the **Client secret**. Google [shows the secret only now](https://support.google.com/cloud/answer/15549257), so go straight on to step 7 or save it in your password manager.

The app can stay in **Testing**. For apps that only ask for email and profile, the list of test users [does not limit who can sign in](https://support.google.com/cloud/answer/15549945). In your copy, that is the job of the list from step 5 and the hook from step 7.

Google's sign-in screen will show `PROJECT-ID.supabase.co` instead of your app name. This is normal for apps that Google has not verified and does not affect signing in.

## 7. Set up sign-in in Supabase

Everything is under **Authentication**, except the last point.

1. [**Sign In / Providers**](https://supabase.com/dashboard/project/_/auth/providers)

   | Setting | Value |
   | --- | --- |
   | **Allow new users to sign up** | On. Who is let in is decided by the hook in point 3 |
   | **Allow anonymous sign-ins** | On. People who open a share link need it |
   | **Email** | Off |
   | **Google** | On, with the Client ID and Client secret from step 6 |

   The **Callback URL** shown in the Google settings must be the same as the redirect URI in step 6.

2. [**URL Configuration**](https://supabase.com/dashboard/project/_/auth/url-configuration): enter `https://YOUR-ID.github.io/calendar/` both as **Site URL** and under **Redirect URLs**. Type it exactly, with the `/` at the end.

3. [**Hooks**](https://supabase.com/dashboard/project/_/auth/hooks): add a **Before User Created** hook of the type Postgres, with the schema `public` and the function `check_new_user`, and turn it on.

   > ⚠️ **Do not skip the hook.** It turns away everybody who is not on your list and has no valid share link. Without it, strangers could not store calendars, but they could fill your project with empty accounts.

4. [**Realtime → Settings**](https://supabase.com/dashboard/project/_/realtime/settings): turn **Allow public access** off.

## 8. Create a Turnstile widget

1. In Cloudflare, open [**Turnstile**](https://dash.cloudflare.com/?to=/:account/turnstile) and choose **Add widget**.
2. Any name. **Hostname**: `YOUR-ID.github.io`, without `https://` and without `/calendar/`. **Widget mode**: **Managed**. If asked for a region, choose **Rest of World**.
3. After **Create** you see two keys. The **Site key** goes into `server.json` in the next step. The **Secret key** goes into Supabase in step 12 and nowhere else. You can look both up again later in the settings of the widget.

## 9. Connect the app to your server

1. In Supabase, open [**Settings → API Keys**](https://supabase.com/dashboard/project/_/settings/api-keys/) and copy the **Publishable key**. Do not copy a **Secret key**.
2. In your fork, edit `server.json` again and enter your three values:

   ```json
   {
     "url": "https://PROJECT-ID.supabase.co",
     "publishableKey": "sb_publishable_...",
     "turnstileSiteKey": "0x4..."
   }
   ```

   Replace all three placeholders, and put no `/` at the end of the URL. Before you go on, look at the key once more: it must start with `sb_publishable_`.

3. **Commit changes**, then wait in the **Actions** tab for the green check mark.
4. Open your calendar and reload it. The old page can stay in the cache for up to ten minutes.

## 10. Replace the original operator's details

Once a server is connected, the palette menu links to **About** and **Privacy**. These pages still name the original developer as the operator. **You run this copy, so change them before anybody else uses it.**

| File | Change |
| --- | --- |
| `public/privacy.html` | Operator (`Kimtona` and the link), effective date, and the contact link under **Contact**, each in the English and the Korean part |
| `public/terms.html` | Operator and effective date, in both parts |
| `public/about.html` | Nothing is required. You can add a link to your own repository next to **Source code** |

Use the pencil icon and search the page for `Kimtona`. Then read both texts once: they describe what the unchanged app does, so if you change how the app handles data, they have to change too.

- If you use GitHub Issues as the contact, turn them on first under **Settings → General → Features → Issues**. They are off in new forks.
- If your app has another name, replace `Mini Calendar` in the three files as well.
- Keep the file `LICENSE` as it is. The MIT license requires the original copyright notice to stay.
- Optional: in `src/server.ts`, the line `const HOME = 'https://kimtona.github.io/calendar/'` can be changed to your address. It only matters if somebody saves the page as a file and copies a share link from there. A copy on the web always uses its own address.

## 11. Check that everything works

**It uses only your server**

- [ ] Open your calendar and show the page source (Windows: `Ctrl+U`, Mac Chrome: `⌥⌘U`). Search for `xjxycxyxtramxrdulwxe`, which is the ID of the original project. There must be **no result**. Then search for your own `PROJECT-ID`: it must be there.
- [ ] Open `https://PROJECT-ID.supabase.co/auth/v1/settings?apikey=YOUR-PUBLISHABLE-KEY`. The text must contain `"google":true`, `"anonymous_users":true`, `"email":false` and `"disable_signup":false`.

**Sign-in and sync**

- [ ] Palette menu → **Cloud sync** → **Continue with Google**. You come back to your own address, and the **Cloud sync** window, now behind the cloud icon at the bottom right, says **Everything is up to date.**
- [ ] In Supabase, **Authentication → Users** shows your account.
- [ ] Sign in on a second device. An event you add on one appears on the other.
- [ ] If you have a second Google account that is not on your list, try it in a private window. The app must say **This Google account can’t use cloud sync here**, and the account must **not** appear under **Authentication → Users**. If it does, the hook from step 7 is not on.

**Sharing**

- [ ] Choose one mode at the top (not **All**), then the share icon at the top right → **+ New link**. Set **Permission** to **Can view** and **Date range** to **Custom date range** → **Create link** → **Copy**.
- [ ] Open the link in a private window. Only events in that range are shown, and nothing can be edited.
- [ ] Change an event in the range in your own window. The private window follows.
- [ ] Create a second link with **Can edit** and check that a change made there arrives in your calendar.
- [ ] Choose **Turn off** for the links. The open private window says that the mode **is no longer shared with you**. If you open the link again, it says **This link doesn’t work any more.**

## 12. Turn on CAPTCHA

Do this **after** step 9 is published. If it is on before the app knows your site key, new visitors cannot open share links.

1. In Supabase, open [**Authentication → Bot and Abuse Protection**](https://supabase.com/dashboard/project/_/auth/protection).
2. Turn on **Enable CAPTCHA protection**, choose **Turnstile** and enter the **Secret key** from step 8.
3. Create a new share link and open it in a **new** private window. It must open as before, usually without showing anything.

The check only runs when a browser opens a share link for the first time. If something goes wrong, turn it off in the same place. The app works both ways.

**You are done.** To bring along events from another address, use **Export JSON** there and **Import JSON** here. Data does not move by itself, because browsers keep it separately for each address.

---

# Later

## Who can do what

The SQL files from step 5 set all of this up. There is nothing to configure by hand.

| Who | Can |
| --- | --- |
| Not signed in | Use the calendar in the browser. Nothing on the server |
| Google account on your list | Store its own calendars, create links and turn them off |
| Anybody with a share link | See, or edit, exactly what that link allows |
| Everybody else | Not even create an account |
| You, in the Supabase dashboard | **Read everything stored in the project.** Tell the people you allow |

- **Row Level Security (RLS)** is on for every table, without any policy. This is intended: no table can be read or changed directly. The app can only call functions that check the permission each time.
- The only policy belongs to `realtime.messages`. It decides who hears that a calendar has changed. The message contains no events.
- Date ranges, hidden notes and read-only links are enforced by the database, not just by the page.

> [!WARNING]
> Supabase's **Security Advisor** reports `rls_enabled_no_policy` and `authenticated_security_definer_function_executable` for this design. Both are expected. Do not "fix" them by adding policies, granting rights on tables or turning RLS off, and do not add the schema `private` to the exposed schemas. Any of these can expose calendars.

To remove somebody, run this. It takes effect at once, and what they have on their own devices stays there.

```sql
delete from private.cloud_users where email = 'someone@gmail.com';
```

To see who is allowed, run `select * from private.cloud_users;`.

## Get updates from the original

Your fork does not change until you want it to.

1. In your calendar, save a copy with **Export JSON**.
2. Look at the [migrations of the original](https://github.com/Kimtona/calendar/tree/main/supabase/migrations). If there are files that you have not run yet, run them in the SQL Editor, oldest first and each only once. Never run a file a second time. If you did run `20261228000000_selections.sql` again, run `20261228120000_several_modes.sql` once more: it brings back the current functions and changes no data. What is new in each version is in the [changelog](../CHANGELOG.md) (in Korean).
3. In your fork choose **Sync fork → Update branch**.

   > ⛔ **Never choose Discard commits.** It throws away your changes and puts the original server back into `server.json`.

4. If GitHub reports a conflict, choose **Open pull request** and resolve it there. In `server.json`, **always keep your own three values**. In `public/privacy.html` and `public/terms.html`, keep your own details.
5. Open `server.json` in your fork and make sure that it holds your values.
6. Wait for the green check mark in the **Actions** tab. If no run has started, use **Deploy → Run workflow**. Then repeat the first check of [step 11](#11-check-that-everything-works).

**If you did discard your commits:** enter your three values in `server.json` again and commit. Your calendars are still in your Supabase project. Then repeat step 10.

## Free plan limits

Checked in December 2026. The linked pages have the current numbers.

| Service | Limit | What it means here |
| --- | --- | --- |
| Supabase | [Paused after about a week with little activity](https://supabase.com/docs/guides/platform/free-project-pausing) | You get an email first. Choose **Resume project** in the dashboard, up to one year later. Meanwhile the calendars on your devices keep working, but sync and links do not |
| Supabase | [2 active projects, 500 MB database, 5 GB traffic, 50,000 monthly users](https://supabase.com/pricing) | Far more than a few people need |
| Supabase | [200 live connections at a time](https://supabase.com/docs/guides/realtime/limits) | Open calendars of all people together |
| Supabase | No automatic backups | Use **Export JSON** now and then. The file contains all modes, but not the links |
| Supabase | [30 new visitors an hour from one network](https://supabase.com/dashboard/project/_/auth/rate-limits) | Raise the limit for anonymous sign-ins if a whole class opens a link at once |
| Google | [Sign-in clients unused for six months are deleted](https://support.google.com/cloud/answer/15549257) | Devices that stay signed in do not count as use. Sign in once in a private window every few months. You get an email 30 days before |
| Cloudflare | [20 widgets, unlimited checks](https://developers.cloudflare.com/turnstile/plans/) | One widget is enough |
| GitHub Pages | [100 GB traffic a month, no commercial services](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits) | With a free account the repository has to stay public |

The app has limits of its own: 5,000 events and 1,000,000 characters per mode, 20 links per mode, 200 people per link. A mode can also hold up to 5,000 events that belong to other modes, and so can one made with **Shared**.

As long as you stay on the free plans, going over a limit does not cost money. The service is restricted instead.

All pages under `YOUR-ID.github.io` share the same browser storage. Do not publish a second copy of this app in the same GitHub account, and do not publish code there that you do not trust.

## If a secret leaks

Deleting the file or the commit is not enough, because old versions stay readable. **Replace the secret first.** The app does not use the first three, so you can replace them without breaking anything.

| Leaked | What to do |
| --- | --- |
| Supabase **Secret key** | [**Settings → API Keys**](https://supabase.com/dashboard/project/_/settings/api-keys/): delete it. The app does not need one |
| Supabase `service_role` key | On the same page, disable the legacy API keys |
| Database password | **Database → Settings**: reset it |
| Google **Client secret** | Google Cloud **Clients** → your client → **Add secret**. Enter the new one in Supabase, then disable and delete the old one |
| Turnstile **Secret key** | Widget → **Settings → Rotate Secret Key**. Enter the new one in Supabase. The old one [stays valid for two hours](https://developers.cloudflare.com/turnstile/troubleshooting/rotate-secret-key/) |
| A share link | In the calendar: **Reset link** or **Turn off** |

## Troubleshooting

| What you see | Reason |
| --- | --- |
| Nothing happens in the **Actions** tab | Workflows are still off in your fork, see step 3 |
| The run fails at `configure-pages` | **Settings → Pages → Source** is not set to **GitHub Actions** |
| `server.json must hold the publishable key` | Another key is in `server.json`. If it is a secret one, see [If a secret leaks](#if-a-secret-leaks) |
| `server.json must hold the site key of Turnstile` | The site key is incomplete, or it is the secret key |
| `… in JSON at position …` | A quotation mark or comma is missing in `server.json` |
| **Cloud sync** is missing in the menu | `url` is empty, or your browser still has the old page. Wait ten minutes and reload |
| Google says `redirect_uri_mismatch` | The redirect URI in step 6 is not exactly the **Callback URL** shown in Supabase |
| After signing in you land on `kimtona.github.io` | Your page still uses the original server. Do step 9 again, **with your own values** |
| After signing in you land on `localhost` or on a page that does not exist | The addresses in **URL Configuration** are wrong, see step 7 |
| **This Google account can’t use cloud sync here** | The address is not on your list, or you chose another account. See step 5 |
| **Couldn’t confirm that you are human** | The hostname in Turnstile is wrong, the secret key in Supabase belongs to another widget, or a content blocker is on |
| **This link doesn’t work any more** for a brand-new link | The link was not copied completely, or it was turned off or reset |
| **Couldn’t reach the server** | Your Supabase project is paused, or the project URL is wrong |

Questions about the original code are welcome in its [Issues](https://github.com/Kimtona/calendar/issues). Leave out keys, email addresses and share links: Issues are public. The original developer cannot see or repair your Supabase project.
