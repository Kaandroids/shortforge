---
id: 0009
status: accepted
date: 2026-12-01
features: [links, stats, accounts, operations]
supersedes: none
---
# The admin interface is a redesigned React single-page app built with Mantine, meeting WCAG 2.2 AA

## Context

Users rely on the admin interface to create, find, edit and delete links and to read statistics. In the PHP system this product replaces:
- the interface was server-rendered pages with jQuery;
- it re-sorted and re-counted tables in the browser, which broke counters above 999, sorted by the wrong column and misnumbered rows after a delete;
- it lost the search text when paging;
- it rendered charts with a script loaded from Google;
- it did not work without JavaScript.

The stack is React. One developer maintains the product, and the interface should look finished without a design team.

## Decision

- **Delivery:** the admin interface is a single-page React application served at `/admin`. It talks only to the public JSON API, with the session cookie, so everything it can do is also available through the API. Account and user management need a signed-in session, not an API key (see the accounts decision).
- **Server-side state:** searching, filtering, sorting and pagination happen on the server, and the browser never recomputes counts. The URL holds the list state, so links and the back button work.
- **Components and charts:** the components come from Mantine. Charts are drawn with Mantine Charts, which are bundled and need no third-party script.
- **Theme:** light and dark themes follow the operating system, with a manual switch. The design tokens are Mantine's defaults, with one brand colour.
- **Accessibility:** the target is WCAG 2.2 level AA. Every action is reachable by keyboard, focus is visible, and charts have a table fallback.
- **Language:** the interface is in English only for now, with strings kept in one place so that translations can be added later.
- **Public statistics page:** this page is part of the same application, served at `/{keyword}+`.
- **Screens are redesigned, not copied:**
  - a link list with search and filters;
  - a create dialog;
  - an edit dialog;
  - a link detail page with statistics;
  - users and API keys;
  - the first-run setup;
  - the "quick shorten" page that the bookmarklet opens.
- **No JavaScript:** pages require JavaScript. The redirect itself does not.

## Alternatives considered

### Server-rendered pages (templates)

This would keep pages working without JavaScript, but it means a second rendering approach beside the React that the stack asks for.

### A headless component kit (Radix) with custom styling

This gives more control over the look, but more work for one developer to reach an accessible, finished result.

### Keep the old screen layouts

Their layout depended on browser-side table manipulation that caused several defects. A redesign around server-side lists is simpler.

## Consequences

- One bundle (about 300 KB gzipped) is loaded on admin and statistics pages. It is cached by the browser and does not affect redirects.
- Translations are a later addition. Every visible string goes through one helper from the start.
- Visitors with JavaScript disabled see a notice on the statistics page instead of figures.
