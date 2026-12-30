# IndexNow (Bing / ChatGPT search)

This site uses IndexNow to notify search engines when pages change.

## Automatic

- Marketing site URLs are pinged at most once per day by the scheduled cron job.
- When an admin launches a customer website, that site's homepage is pinged automatically.

## Manual trigger after a deploy

Run this after deploying changes to marketing pages:

```
curl -X POST https://myrestaurant.cc.cd/api/indexnow \
  -H 'Content-Type: application/json' \
  -d '{"urlList":["https://myrestaurant.cc.cd/","https://myrestaurant.cc.cd/sitemap.xml"]}'
```

For a customer site, run it on that site's domain:

```
curl -X POST https://customer-domain.example/api/indexnow \
  -H 'Content-Type: application/json' \
  -d '{"urlList":["https://customer-domain.example/"]}'
```

## Key file

The verification key file is served at `/{INDEXNOW_KEY}.txt` on every host.
Key: `1234567890abcdef1234567890abcdef`