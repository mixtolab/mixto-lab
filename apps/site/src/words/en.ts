import type { Words } from "./words";

export const en: Words = {
  lang: "en",
  home: "/",
  privacyPath: "/privacy/",
  other: { lang: "es", name: "Español" },
  title: "Mixto Lab: the BI platform you actually own",
  description:
    "Open source BI that runs on your Mac or on your own servers. Connect your databases, define your metrics once and publish pages your team can filter.",
  nav: { label: "Main", privacy: "Privacy", github: "GitHub", home: "Mixto Lab, front page" },
  hero: {
    title: ["The BI platform", "you actually own."],
    lead: "Connect your databases, define your metrics once and publish pages your team can filter. It runs on your Mac or on your own servers, and it is open source.",
    download: "Download for Mac",
    server: "Run it on a server",
    pause: "Pause the light",
    play: "Move the light again",
  },
  steps: {
    title: "From your database to a page your team reads",
    connect: {
      title: "Connect what you already have",
      text: "It only reads: nothing changes in your databases.",
      sources: [
        "PostgreSQL",
        "MySQL",
        "MariaDB",
        "SQL Server",
        "MongoDB",
        "BigQuery",
        "Spreadsheets",
        "CSV, Excel, JSON",
      ],
    },
    define: {
      title: "Define each metric once",
      text: "Sales or margin live in a model, and every page computes them the same way.",
      name: "Margin rate",
      formula: ["[margin]", "[sales]"],
      value: "56.1%",
    },
    read: {
      title: "Read it anywhere",
      text: "You build the page once. It works on a large screen and on a phone, in light and dark.",
      alt: "A sales page of Mixto Lab on a phone, with example data: sales, orders, average order and margin rate",
    },
  },
  agent: {
    title: "Ask your agent for the page",
    text: "Tell your own AI agent what you want to know. It builds a real page in Mixto Lab and changes it as you talk.",
    points: [
      [
        "It sees what you can see.",
        "An agent has the permissions of whoever authorized it, never more.",
      ],
      ["It drafts, you publish.", "No agent can publish a page."],
      ["Off until you turn it on.", "And each call it makes is on record."],
    ],
    pause: "Stop the film",
    play: "Play the film",
    alt: "Someone asks their agent which stores are behind goal. The agent creates the page in Mixto Lab, adds a chart when asked, and the person publishes it. The data is an example",
  },
  data: {
    title: "Your data does not come to us.",
    text: "There is no account to open with us and no copy of your data on our side. This is what goes out of the Mac app, and when.",
    out: [
      [
        "To GitHub",
        "It asks whether there is a newer version. It says nothing about you or your data.",
      ],
      ["To your sources", "It connects straight to the databases and files you add."],
      ["To Google", "Only if you choose to sign in with Google."],
      ["To an AI provider or agent", "Only if you connect one, with your own key."],
    ],
    link: "Read the privacy policy",
  },
  run: {
    title: "Start today",
    mac: {
      title: "On your Mac",
      text: "A window with a whole Mixto Lab inside. Everything runs on your computer. It is signed and checked by Apple, and it updates itself.",
      note: "A preview. For Macs with an Apple chip and macOS 13 or later.",
    },
    server: {
      title: "On your server",
      text: "With Docker and 4 GB of memory. These lines start one to try on your own computer.",
      guide: "Installation guide",
    },
  },
  lost: {
    title: "Page not found",
    text: "There is nothing at this address.",
    link: "Go to the front page",
  },
  foot: {
    label: "More",
    license: "Free and open source, under the Apache 2.0 license.",
    code: "Code",
    versions: "Versions",
    privacy: "Privacy",
  },
  privacy: {
    title: "Privacy",
    metaTitle: "Privacy policy · Mixto Lab",
    description:
      "What Mixto Lab does with your data: what stays with you, what goes out, to whom and why.",
    updated: "Last updated on January 1, 2027",
    lead: "Mixto Lab is open source software that runs on your computer or on your own servers. We do not host it, so what you keep in it does not reach us. This page says what does go out, to whom and why.",
    sections: [
      {
        id: "stays",
        title: "What stays with you",
        body: [
          "Each installation keeps its own data: the accounts of the people who use it (name, email, groups and permissions and, if they have one, the password, which is stored in a form that cannot be read back), the connections and their credentials, which are encrypted, and the pages, the files you upload and the record of changes. It also keeps your drafts, your favorite pages and what you last chose in each page. To protect accounts it also keeps the address and the browser each session was opened from.",
          "In the Mac app all of this is in your computer. On a server, whoever runs that server decides who sees it and for how long it is kept. If your company gave you the account, ask them: we have no access to it.",
        ],
      },
      {
        id: "usage",
        title: "What it notes while you use it",
        body: [
          "Each installation notes how it is used, to find pages nobody looks at anymore, access to review and queries that fail. None of this leaves it or reaches us.",
        ],
        list: [
          [
            "The pages you open.",
            "Since version 0.4.7: which one, when and how long it took to load. It is deleted after 90 days; of the last time each page was opened the date stays, without the person. Whoever builds the pages sees how many people opened each one, never who.",
          ],
          [
            "The last time you came in.",
            "Since version 0.4.7, to the hour. Only whoever manages the members sees it.",
          ],
          [
            "The queries.",
            "Who ran each one, when, how long it took and how it ended, without the data it returned. It is deleted after 90 days, unless whoever runs the server changes it.",
          ],
          [
            "The analyst and your agents.",
            "When they were used, what each agent read and what each question to the analyst cost, never what was asked nor what it answered. What is noted of agents is deleted after 90 days, unless an administrator changes it. What is noted of the analyst stays while the workspace exists.",
          ],
          [
            "The changes.",
            "Who changed what, when and from which internet address. It stays while the workspace exists.",
          ],
        ],
      },
      {
        id: "goes-out",
        title: "What goes out, and when",
        list: [
          [
            "New versions.",
            "The Mac app asks GitHub for a file with the latest version when it opens, every hour and when you come back to it, and downloads the new one from there. GitHub sees your internet address, as with any download. Nothing about you or your data goes in that request.",
          ],
          [
            "Your sources.",
            "The app connects to the databases, files, services and images whose address you give it, with the credentials you give it.",
          ],
          ["Signing in with Google.", "Only if you choose it. The next section explains it."],
          [
            "The analyst.",
            "It is off until someone sets an AI provider with their own key. From then on, what you ask it and the figures it needs to answer go to that provider, under its terms.",
          ],
          [
            "Your agents.",
            "They are off until an administrator turns them on. An agent receives what the person who authorized it can see, within the limit set for each connection.",
          ],
          [
            "On a server.",
            "Invitations and password links go out through the mail server set by whoever runs it, and the name of its domain reaches the authority that issues its HTTPS certificate.",
          ],
        ],
      },
      {
        id: "google",
        title: "Signing in with Google",
        body: [
          "It is optional: you can always use an email and a password. If you choose it, the app asks Google for the basic data of your account: an identifier, your email address and whether it is verified, your name and your picture.",
          "The app uses the email to find the account it belongs to, the name to fill in yours if it is new, and the identifier to recognize you next time. Those three are kept in your installation. It does not use or keep the picture, nor the access keys Google hands over. It does not ask to read your messages, your files, your calendar or your contacts.",
          "All of this happens between your installation and Google. It does not pass through us: we do not receive it, sell it, share it, use it for advertising or train any AI with it.",
          "To undo it, disconnect Google in “Your account”, inside the app, and remove the access in [your Google account](https://myaccount.google.com/connections).",
          "Mixto Lab’s use and transfer of information received from Google APIs adheres to the [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy), including the Limited Use requirements.",
          "Connecting a spreadsheet, a Drive folder or BigQuery is something else: it uses a credential that you create in your own Google project, and has nothing to do with how you sign in.",
        ],
      },
      {
        id: "site",
        title: "This website",
        body: [
          "It has no cookies, no analytics and nothing loaded from other companies. Cloudflare serves it, and to deliver and protect it sees your internet address and your browser. The downloads come from GitHub, which has [its own policy](https://docs.github.com/en/site-policy/privacy-policies/github-general-privacy-statement).",
        ],
      },
      {
        id: "writing",
        title: "If you write to us",
        body: [
          "We receive your address and what you tell us, and use it only to answer you. The message goes through Cloudflare and is kept in a Google mailbox. You can ask us for a copy, to correct it or to delete it.",
        ],
      },
      {
        id: "changes",
        title: "Changes and contact",
        body: [
          "If this changes, the new version will be on this page with its date. For any question about your data, write to [hola@mixtolab.com](mailto:hola@mixtolab.com).",
        ],
      },
    ],
  },
};
