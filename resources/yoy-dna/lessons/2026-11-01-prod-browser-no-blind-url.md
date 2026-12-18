# [browser-automation] Never invent a URL — scrape the real links first

## Task
Navigate inside a site, especially a dashboard with multi-level paths or an admin interface.

## Solution
**Do not assemble URLs from memory. Extract the page's real links and start from those.**

1. **Before navigating, collect the links already on the page**: `document.querySelectorAll('a')` and read the `href` values.
2. **Guessing a path from memory** (for example `/dashboard/project/xxx/database/advisors`) is the single largest source of 404 loops. The real entry point is often on a banner or the home page, not at the path you imagined.
3. **Use the site's own sort and filter controls**, then verify the result count and order.
4. **On a bot block or CAPTCHA**: try one alternative entry URL; if that fails, follow the task's instructions — do not try to defeat the challenge.
5. **Close any login popup** that appears; never leave it sitting over the page.
