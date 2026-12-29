# Pest Control for X

A browser extension that hides posts on X by words, flags and the country an account is based in.
Hidden posts shrink to a thin bar that says why, with buttons to show the post or block the account.

<img src="docs/feed.png" width="600" alt="A feed where four posts and one quoted post are replaced by bars such as “Hidden by “crypto” in bio”, each with Block and Show buttons">

*Demo feed with made-up accounts.*

## Install

[Download the ZIP](https://github.com/rodpk/x-pest-control/archive/refs/heads/main.zip) and unzip it, or clone this repo.

**Chrome, Edge, Brave** (version 136 or later)

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and pick the folder with `manifest.json` in it.
3. Reload X.

**Firefox** (version 140 or later)

1. Open `about:debugging#/runtime/this-firefox`.
2. Click **Load Temporary Add-on…** and pick `manifest.json`. Firefox removes it when you close the browser.
3. Reload X.

## Use

Click the extension's icon and set your filters. They apply right away.

<img src="docs/settings.png" width="400" alt="The settings: a sentence that reads “Hide posts when the name contains”, a list of countries with Flag and Based in buttons, and accounts to never hide">

- **Words and emoji**: pick where to look, type a word or an emoji and press Enter. To hide everyone with 🏴‍☠️ in their name, choose *the name* and add 🏴‍☠️. Only whole words count: `art` doesn't match `party`. You can paste a list, one per line.
- **Countries**: **Flag** matches the flag emoji in a profile, **Based in** matches X's “Account based in”. The first row, **Any country**, covers every flag.
- **Never hide**: people you follow (on by default) and any account you add. Your own posts always stay.

On a hidden post, **Block** blocks the account on X right away, with no confirmation. **Unblock** takes its place in case you change your mind.

If only a quoted post matches, only the quote is hidden.

## Good to know

- X's feed doesn't include bios or countries, so the extension looks them up through X, about one account per second. New accounts may show for a moment before they are hidden.
- X limits country lookups to about 50 at a time. Results are saved for 30 days, so this improves with use.
- Settings and saved results stay in your browser. The extension only talks to X.
- It relies on X's internals, so an X update can break it.

Not affiliated with X. [MIT license](LICENSE). Flags in the settings are from [Twemoji](https://github.com/jdecked/twemoji), [CC-BY 4.0](https://creativecommons.org/licenses/by/4.0/).
