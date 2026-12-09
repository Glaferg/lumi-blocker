"use strict";
/*
 * A small starter deck of well-known sites, bundled so the sorter works with no
 * browsing history (or a cleared one). Nothing here is applied on its own: the
 * person sorts each card. "w" = work, "d" = distraction, "m" = mixed use.
 * "o" marks an obvious distraction host (the only ones preselected for the
 * watch list on the Apply screen). Titles are generic, written for this list.
 */
(function (root) {
  const ROWS = [
    // Work and study
    "khanacademy.org|w|Khan Academy | Free Online Courses, Lessons & Practice",
    "coursera.org|w|Coursera | Online Courses & Credentials",
    "edx.org|w|edX - Online courses from the world's best universities",
    "wolframalpha.com|w|Wolfram Alpha: Computational Intelligence",
    "desmos.com|w|Desmos | Graphing Calculator",
    "geogebra.org|w|GeoGebra - Dynamic Mathematics for Everyone",
    "overleaf.com|w|Overleaf, Online LaTeX Editor",
    "arxiv.org|w|arXiv.org e-Print archive",
    "jstor.org|w|JSTOR: Journals, books and primary sources",
    "notion.so|w|Notion - notes, tasks, wikis",
    "slack.com|w|Slack | Where work happens",
    "zoom.us|w|Zoom - Video Conferencing, Cloud Phone, Webinars",
    "office.com|w|Microsoft 365 - Word, Excel, PowerPoint",
    "stackoverflow.com|w|Stack Overflow - Where Developers Learn, Share, & Build Careers",
    "python.org|w|Welcome to Python.org",
    "nodejs.org|w|Node.js - Run JavaScript Everywhere",
    "npmjs.com|w|npm | Build amazing things",
    "rust-lang.org|w|Rust Programming Language",
    "w3schools.com|w|W3Schools Online Web Tutorials",
    "leetcode.com|w|LeetCode - The World's Leading Online Programming Learning Platform",
    "gitlab.com|w|GitLab: The DevSecOps Platform",
    "figma.com|w|Figma: The Collaborative Interface Design Tool",
    "trello.com|w|Trello | Organize anything",
    "asana.com|w|Asana · Manage your team's work, projects, & tasks",
    "linear.app|w|Linear - Plan and build products",
    "dropbox.com|w|Dropbox - Keep life organized",
    "grammarly.com|w|Grammarly: Free Writing AI Assistant",
    "quizlet.com|w|Quizlet: Study tools & learning resources",
    "duolingo.com|w|Duolingo - The world's best way to learn a language",
    "docs.google.com|w|Untitled document - Google Docs",
    "mail.google.com|w|Inbox - Gmail",
    "drive.google.com|w|My Drive - Google Drive",
    "calendar.google.com|w|Google Calendar - Week",
    "scholar.google.com|w|Google Scholar",
    "classroom.google.com|w|Google Classroom",
    "instructure.com|w|Canvas Dashboard - Courses and assignments",
    "nature.com|w|Nature | Science journal, research articles",
    "sciencedirect.com|w|ScienceDirect.com | Science, health and medical journals",
    "nih.gov|w|National Institutes of Health (NIH) | Research and health",
    "mayoclinic.org|w|Mayo Clinic - Health information and diseases",
    "irs.gov|w|Internal Revenue Service | Taxes",
    "chase.com|w|Chase Online - Banking and accounts",
    "zotero.org|w|Zotero | Your personal research assistant",
    "readthedocs.io|w|Read the Docs - documentation hosting",
    "codepen.io|w|CodePen: Online Code Editor",
    "replit.com|w|Replit - Build software collaboratively",
    "vercel.com|w|Vercel: Build and deploy the best web experiences",
    "cloudflare.com|w|Cloudflare - The Web Performance & Security Company",
    "hackerrank.com|w|HackerRank - coding practice and interview prep",
    "indeed.com|w|Indeed - Job Search",
    "turbotax.com|w|TurboTax Official Site - File taxes online",
    // Distractions
    "tiktok.com|d|o|TikTok - Make Your Day",
    "instagram.com|d|o|Instagram - photos and reels",
    "facebook.com|d|o|Facebook - log in or sign up",
    "x.com|d|o|Home / X",
    "twitter.com|d|o|Home / Twitter",
    "tumblr.com|d|o|Tumblr - dashboard and blogs",
    "9gag.com|d|o|9GAG: Go Fun The World - funny memes and gifs",
    "imgur.com|d|Imgur: The magic of the Internet - memes and viral images",
    "4chan.org|d|o|4chan - boards",
    "archiveofourown.org|d|o|Archive of Our Own - fanfiction works and fandoms",
    "fanfiction.net|d|o|FanFiction - unleash your imagination, fandom stories",
    "wattpad.com|d|o|Wattpad - Where stories live, free stories and novels",
    "deviantart.com|d|o|DeviantArt - fan art and community",
    "pixiv.net|d|o|pixiv - illustration and manga community",
    "knowyourmeme.com|d|o|Know Your Meme - internet culture and memes",
    "tvtropes.org|d|o|TV Tropes - the pop culture wiki",
    "netflix.com|d|o|Netflix - Watch TV Shows Online, Watch Movies Online",
    "hulu.com|d|o|Hulu | Stream TV and movies",
    "disneyplus.com|d|o|Disney+ | Movies and shows",
    "max.com|d|Max: Stream HBO, TV series, movies",
    "primevideo.com|d|Prime Video: Watch movies and TV shows",
    "crunchyroll.com|d|o|Crunchyroll - Watch Anime Online",
    "twitch.tv|d|o|Twitch - live streams and games",
    "roblox.com|d|o|Roblox - play games and explore worlds",
    "steampowered.com|d|Steam Store - games and deals",
    "epicgames.com|d|Epic Games Store - games",
    "miniclip.com|d|Miniclip - free online games",
    "poki.com|d|Poki - play free online games",
    "crazygames.com|d|CrazyGames - free online games",
    "newgrounds.com|d|Newgrounds - games, movies, and art",
    "webtoons.com|d|o|WEBTOON - read webcomics and manga",
    "mangadex.org|d|o|MangaDex - read manga online",
    "tapas.io|d|Tapas - webcomics and novels",
    "character.ai|d|o|Character.AI - chat with AI characters",
    "janitorai.com|d|o|Janitor AI - character chat and roleplay",
    "buzzfeed.com|d|BuzzFeed - quizzes, celebrity news and viral lists",
    "snapchat.com|d|o|Snapchat - chat and stories",
    "pinterest.com|d|Pinterest - ideas and inspiration boards",
    "threads.net|d|o|Threads - posts and conversations",
    "bsky.app|d|Bluesky - posts from people you follow",
    "espn.com|d|ESPN - sports scores, news and highlights",
    "tmz.com|d|TMZ - celebrity gossip and entertainment news",
    "boredpanda.com|d|Bored Panda - funny pictures and viral stories",
    "giphy.com|d|GIPHY - animated gifs and memes",
    "ifunny.co|d|iFunny - funny memes and videos",
    "fandom.com|d|o|Fandom - wikis and fan communities for games, TV and movies",
    "kongregate.com|d|Kongregate - free online games",
    "itch.io|d|itch.io - indie games",
    "minecraft.net|d|Minecraft Official Site - games and updates",
    "leagueoflegends.com|d|League of Legends - champions and news",
    // Mixed use
    "youtube.com|m|YouTube",
    "reddit.com|m|Reddit - Dive into anything",
    "discord.com|m|Discord - Group Chat That's All Fun & Games",
    "linkedin.com|m|LinkedIn: Log In or Sign Up",
    "quora.com|m|Quora - A place to share knowledge and better understand the world",
    "medium.com|m|Medium - Where good ideas find you",
    "github.com|m|GitHub: Let's build from here",
    "wikipedia.org|m|Wikipedia, the free encyclopedia",
    "amazon.com|m|Amazon.com: Online Shopping for Electronics, Apparel, Books",
    "stackexchange.com|m|Stack Exchange - questions and answers",
    "archive.org|m|Internet Archive: Digital Library of Free & Borrowable Texts",
    "huggingface.co|m|Hugging Face - The AI community building the future"
  ];
  function parse(row) {
    const p = row.split("|");
    const host = p[0];
    const label = p[1] === "w" ? "work" : p[1] === "d" ? "distract" : "mixed";
    const obvious = p[2] === "o";
    const title = p.slice(obvious ? 3 : 2).join("|");
    return { host, label, obvious, title };
  }
  const DECK = ROWS.map(parse);
  const api = { DECK };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.StarterDeck = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
