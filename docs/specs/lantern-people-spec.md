---
title: "Lantern: the People column"
description: "One column, two tabs — Posts you read and People you know — with friendship and subscription shown as separate things"
category: specs
specCategory: features
status: in-progress
date created: Wednesday, December 2nd 2026
date modified: Wednesday, December 2nd 2026
tags:
  - lattice
  - engine
  - chrome
  - lantern
  - feature
type: tech-spec
---

```
   ┌───────────────────────────┐
   │  Following          3 new │
   ├─────────────┬─────────────┤
   │   Posts     │    People   │
   ├─────────────┴─────────────┤
   │  ● dantedino     friend   │
   │        ✓ subscribed       │
   │  ○ a2a0          friend   │
   │        subscribe →        │
   └───────────────────────────┘

   the light shows you people,
   not just their posts.
```

# Lantern: the People column

> *A friend is not an email subscription. Both belong in the panel, and both should be visible.*

## Why this exists (#1907)

#1906 replaced Lantern's friends column with the feed, on a ruling that said "the feed replaces friends". It was decided in words and never drawn, and words were taken literally: the friends list stopped rendering. On a grove with two friendships and no subscriptions, the panel read *"You're not following anyone yet."* Nothing had been deleted — it had become invisible, which reads as data loss.

There was a second dead end behind it. The visiting card is hidden when you are already friends with the grove you are visiting, and the list that used to show the friendship was gone. On a2a0's grove the panel offered nothing at all: no relationship, no way to subscribe.

## The ruling

**One column. Two tabs: Posts and People.**

Posts is what you read. People is who you know. They are different questions and each deserves the whole column while you are asking it, which is what a swap gives and a stacked pair of half-lists does not.

**Friendship and subscription are separate, and both are visible.** A grove appears once in People, with a marker for each relationship it has with you:

| state | marker | what the row says |
| --- | --- | --- |
| friend only | `friend` | "their posts won't appear here until you subscribe" |
| subscribed only | `subscribed` | posts appear in Posts |
| both | `friend` + `subscribed` | posts appear in Posts, email goes out |

Subscription is the email subscription (#1548) — unfollowing in People stops the digest, exactly as it does from a post row.

**A grove you are visiting always offers something.** The visiting card stops hiding itself for friends; when you are already a friend it says so and offers the subscription instead. No grove is ever a dead end.

## Stage 2 — the feed shows both, with filters

Decided at the same time, deliberately not in the same change: **Posts shows subscribers' and friends' posts**, with filter chips — `All`, `Subscribed`, `Friends` — so the two can be seen apart.

That is a change to what the feed *is*, not to the panel: today the FeedDO is filled by the digest queue for subscriber tenants only, so friends' posts are not in the reader's feed to filter. It needs the queue, the DO's items, and `/api/feed` to carry an origin (`subscribed` or `friend`) before a chip can mean anything. Filed as its own issue so this one can land as the panel it is.

Until then the People column tells the truth about what the feed will do: a friend who is not subscribed is marked, and their row says their posts will not appear.

## Where it lives

| piece | file |
| --- | --- |
| the column and its two tabs | `libs/engine/src/lib/ui/components/chrome/lantern/LanternFollowing.svelte` |
| the People list | `libs/engine/src/lib/ui/components/chrome/lantern/LanternPeople.svelte` |
| the visiting card | `libs/engine/src/lib/ui/components/chrome/lantern/LanternVisitingCard.svelte` |
| subscriptions for the list | `GET /api/subscriptions` → `getUserSubscriptions` |
| friendships | `friendsStore`, already loaded for every signed-in reader |

## Done when

- [x] The friends list is reachable again — People holds friends and subscribers together
- [x] A grove you already befriend still offers a way to subscribe
- [x] Subscription state is visible per grove without opening anything
- [x] The panel says plainly whether a grove's posts will appear in the feed
- [x] Friends with no subscriptions sees something truthful, not "you're not following anyone yet"
- [x] The design is written down before it was built
