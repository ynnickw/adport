# Pinterest audiences

Create audiences from website visitors, customer lists, engagement or similar people, and check where an audience is used before you change it.

## Create an audience

| Type | Built from | Adport checks |
| --- | --- | --- |
| `VISITOR` | A conversion tag on your site | That the tag is yours. You choose whether to `prefill` with past visitors |
| `CUSTOMER_LIST` | A customer list you uploaded | That the list has not changed |
| `ENGAGEMENT` | People who engaged with your campaigns, ads, Pins or website | That these belong to you |
| `ACTALIKE` | People similar to an existing audience | That the source audience has not changed |

`pinterest_create_audience` creates all four. The new audience is not attached to any ad, and no tracking is installed. Pinterest decides whether a source is eligible.

```prompt
Create a Pinterest audience of people who visited my site, including past visitors.
Do not attach it to an ad group.
```

## Upload a customer list

Use a normal CSV with emails or advertising IDs. Adport hashes the data, creates the list and builds the audience from it with one approval. See [Customer lists](../customer-lists.md) for the steps.

```prompt
Upload the CSV "customers" from my media library to a new Pinterest audience "Customers 2026".
Show me the preview first.
```

Pinterest needs at least 100 matched accounts before it shows ads to a list. It takes no phone numbers.

### Send records you hashed yourself

1. **Prepare the records.** Normalize emails or mobile advertising IDs, then hash them with SHA-256. Adport accepts the types `EMAIL`, `IDFA` and `MAID`.
2. **Create the list** with `pinterest_create_customer_list`. You must confirm that you have the rights to use the data.
3. **Add or remove people** with `pinterest_update_customer_list_records` (`ADD` or `REMOVE`).
4. **Check matching** with `pinterest_get_customer_list`. Pinterest processes lists later, and an accepted upload does not prove a match.
5. **Create the audience** from the list.

Each call takes up to 10,000 different records.

## Read and change audiences

| Tool | What it does |
| --- | --- |
| `pinterest_audiences` | Lists audiences you own (`OWNED`) or that were shared with you (`RECEIVED`) |
| `pinterest_get_audience` | Reads one audience you own, with its rule, size and status |
| `pinterest_audience_usage` | Shows ad groups, derived audiences and shares that use it |
| `pinterest_audience_sources` | Lists the websites of the account owner |
| `pinterest_customer_lists` | Lists customer lists and whether they are ready |
| `pinterest_update_audience` | Changes the name or description. `null` clears the description |
| `pinterest_replace_audience_rule` | Replaces the whole rule but keeps the audience type |
| `pinterest_remove_audience` | Permanently removes an unused audience |

> [!WARNING]
> Replacing a rule affects every ad group that uses the audience. Check `pinterest_audience_usage` first.

- **Shared audiences:** Adport rejects a new rule for an audience that is shared.
- **Removal** needs an explicit confirmation and a complete check that nothing uses the audience.
- **Customer lists stay** when you remove their audience. Pinterest offers no way to delete a list here.

## Technical details

<!-- accordion -->

### Usage checks

`pinterest_audience_usage` reads up to 5,000 items per type, in every ad group status, and shares between advertisers and businesses. If a page is missing, a share cannot be read or a format is unknown, the audience does not count as unused.

Removal uses `operation_type: REMOVE`. Pinterest has no lock, so someone else can start using the audience at the same moment.

### Customer data

Previews show only the number of records and a checksum. Errors never repeat identifiers. A new list is created with `is_nca: false` unless you say otherwise, and this matching choice cannot be changed later. A list's counters and details must match the state you read before you change its members.

### Websites

`pinterest_audience_sources` only works if the signed-in user owns the ad account. It does not claim or verify a website. A listed site may still not be eligible for an engagement audience.

### Changes made by others

Edits compare the name, description and rule with the state you read. A new audience size or status does not block a text edit. This is a check, not a lock on Pinterest's side.

### What was tested

The audience tools have contract tests. They do not prove eligibility, matched people or live processing.

<!-- /accordion -->
