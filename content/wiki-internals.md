# Welcome

Welcome to the unofficial KokoNuts Wiki Project. This is maintained by community members, and is heavily under construction.

## Goal

To provide a better wiki experience than the typical wiki sites, and allow for custom community built features that are unique to our community and style. There are **NO ADS** nor will there ever be. The tech behind this wiki allows for a dynamic wiki feeling experience without the need for paid backend servers, so using some clever tricks, there is no cost to run or maintain this wiki and can be provided freely to all. Additionally most of the logic runs inside your browser, so it should feel faster and more responsive than a backend supported wiki.

## Features

This wiki will support the typical wiki style site feel, but since the community has full control over the site and the tech behind it, we can support more custom and advanced features that other wiki sites don't support. For example: xddtime full 7tv emote support, custom page layouts and interactive experiences, and many more hand crafted community designed features.

## Open Source

The entire wiki source code is fully open and available on [Github](https://github.com/SnareChops/koko-wiki).

## Additional Content

In addition to the normal wiki articles, this site can host additional custom pages for other community projects and if you have something that you feel would be appropriate to add, please reach out.

## Editing / Contributions

The wiki will be maintained by a group of trusted contributors and moderators. These trusted editors can edit the site fully autonomously, but any visitor can suggest edits that can be approved by the trusted editors. Code contributions are handled by the project maintainer, but anyone is free to submit contributions.

Content for the articles uses a custom extended form of standard [Markdown](https://www.markdownguide.org/cheat-sheet/). Custom extensions to the syntax allows for enhanced styling and control of the HTML above what normal Markdown supports. Proper documentation of the extended syntax will be provided when ready.

## Advanced Editing Features

Editing of this wiki done site-wide instead of article per article. Entering edit mode on the site allows changes to multiple pages all at once, and will be stored within your browser so that you can preview and check all of your changes. Submit all of your changes at once when your edits are complete.

The order of the pages in the left menu can be changed too. In edit mode, press **Arrange pages**, then move entries up or down (or drag them) within their folder. The order is saved as one small file, `content/order.json`, so a reorder goes out in the same pull request as your page edits. Pages nobody has placed yet appear after the arranged ones.

[VIM Motions](https://vim.rtorr.com/) are supported while editing and can be enabled through the Settings menu. Custom vim remaps can also be defined to customize to your particular taste.

## Tech Breakdown

The goal behind the tech of the project is to deliver a dynamic feeling wiki experience, without the need for backend servers, and thus removing the cost a typical wiki would incur. This is achieved through automated build processes that fully scan and index each page. These indexes are then delivered to the user's browser as compressed binary blobs, allowing fast full article search with no API calls in the user's browser. The site itself is served statically from the free tier of Github Pages, and in the future could be geo-expanded for better performance through CDNs. The browser does NOT need to download the full content of the wiki when a user visits, and the content of the site is served as normal markdown text files. The client side engine handles all of the transformations to normal HTML content itself. Editing is site-wide instead of article by article. Changes are stored as a set within the user's browser until ready to submit. Submitting a change-set creates a PR in the github repository which is auto-processed for trusted editors, or staged for approval by normal users. Approval triggers a build process that updates the indexes and site content and deploys the changes to the Github Pages site.

Basically a collection of tricks to do what a normal backend server would do, but through pre-processed functions, and letting the client engine fill in the gap.