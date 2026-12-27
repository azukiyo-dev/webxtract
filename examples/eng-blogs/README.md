# Engineering blog ETL

Pull the latest posts from 100 engineering blogs, extract title, authors, date and body with [webxtract](https://www.npmjs.com/package/webxtract), and write a JSON catalog for the table UI at `/blogs.html`.

## Run

From the repository root:

```sh
node examples/eng-blogs/etl.mjs
```

Options:

```sh
node examples/eng-blogs/etl.mjs --posts=6 --target=500 --concurrency=8 --out=site/blogs-catalog.json
```

A short smoke run:

```sh
node examples/eng-blogs/etl.mjs --limit-sources=4 --posts=2 --target=8 --out=/tmp/blogs-catalog.json
```

Tests:

```sh
node --test examples/eng-blogs/rss.test.js
```

The catalog is a JSON object with `articles[]`. Each row has `title`, `domain`, `source`, `authors`, `publishedAt`, `wordCount`, `excerpt`, `url` and `markdown`.
