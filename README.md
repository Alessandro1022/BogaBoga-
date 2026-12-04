# VideoApp – AI-videoapp (Higgsfield-stil)

Användaren väljer en **preset** (kamerarörelse/stil), laddar upp ett foto eller skriver en prompt, betalar med **credits** och får ett klipp på 1–3 minuter. Videomodellerna hyrs via **fal.ai** (MiniMax, Kling, Wan). Allt annat är ert eget: presets, credits, betalning och lagring.

**Stack:** Expo SDK 58 (iOS + webb) · Supabase (Postgres, Auth, Storage, Realtime, Edge Functions) · fal.ai · RevenueCat · GitHub Actions · Vercel (webbversion för test)

```mermaid
flowchart LR
  App[Expo-app / webb] -- "1. generate (JWT)" --> G[generate]
  G -- "2. create_job: dra credits atomiskt" --> DB[(Postgres)]
  G -- "3. submit + signerad webhook-URL" --> FAL[fal.ai]
  FAL -- "4. klar" --> W[fal-webhook]
  W -- "5. kopiera video" --> S[(Storage: videos)]
  W -- "6. complete_job" --> DB
  DB -- "Realtime" --> App
  CRON[pg_cron varje minut] --> R[reconcile-jobs]
  R -- "missad webhook / timeout → refund" --> DB
  RC[RevenueCat] -- köp/förnyelse/refund --> RW[revenuecat-webhook] --> DB
```

## Status – det här är redan gjort

Backenden kör i Supabase-projektet **videoapp** (`betyzlxdgriblmxadmxc`, Stockholm):
- 8 migrations: tabeller, credit-logik, RLS, storage, realtime, presets, produkter
- 5 Edge Functions deployade och röktestade
- cron anropar `reconcile-jobs` varje minut
- interna hemligheter genererade i Vault

**Kvar för att kunna testa:**
1. **FAL_KEY:** Supabase → Edge Functions → Secrets → lägg till `FAL_KEY`.
2. **Inloggning utan mejl (för test):** Authentication → Sign In / Providers → Email → stäng av **Confirm email**. Då loggar man in direkt med e-post + lösenord. Slå på det igen (med egen SMTP, t.ex. Resend) innan riktiga användare släpps in.
3. **Vercel:** importera repot och lägg in de två `EXPO_PUBLIC_*`-variablerna (steg 5 nedan).

Stegen nedan behövs bara om du sätter upp ett nytt Supabase-projekt.

---

## Snabbaste vägen: bara webbläsare (GitHub → Supabase → Vercel)

Ingen terminal behövs. Räkna med ungefär 20 minuter.

### 1. Supabase-projekt
1. Gå till [supabase.com/dashboard](https://supabase.com/dashboard) och välj **New project**. Spara databaslösenordet.
2. **Project ref** är delen `<ref>` i `https://<ref>.supabase.co` (Project Settings → General).
3. Skapa en **Access token** på [supabase.com/dashboard/account/tokens](https://supabase.com/dashboard/account/tokens).

### 2. fal.ai
Skapa en API-nyckel på [fal.ai/dashboard/keys](https://fal.ai/dashboard/keys) och lägg in några dollar i kredit.

### 3. Repo-secrets på GitHub
Gå till repot → **Settings → Secrets and variables → Actions → New repository secret**:

| Secret | Värde |
|---|---|
| `SUPABASE_ACCESS_TOKEN` | token från steg 1.3 |
| `SUPABASE_PROJECT_REF` | ref från steg 1.2 |
| `SUPABASE_DB_PASSWORD` | databaslösenordet |
| `FAL_KEY` | nyckeln från steg 2 |
| `OPENAI_API_KEY` *(valfri)* | gratis moderering av prompter och bilder |

Övriga hemligheter (webhook, cron, RevenueCat) skapas automatiskt i Supabase Vault första gången.

### 4. Deploya backenden
Gå till **Actions → Deploy backend → Run workflow**. Det gör allt:
- kör migrations (tabeller, säkerhet, presets och produkter)
- sätter secrets
- deployar de 5 funktionerna
- kopplar cron-jobbet
- gör om inloggningsmejlet så att det innehåller en 6-siffrig kod

Den kan köras om när som helst.

### 5. Webbversionen på Vercel
1. I Vercel: **Add New → Project** och välj repot. Byggsteg behövs inte, det står i `vercel.json`.
2. Lägg till två **Environment Variables**:
   - `EXPO_PUBLIC_SUPABASE_URL` = `https://<ref>.supabase.co`
   - `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` = Supabase → Project Settings → API Keys → *Publishable key* (eller den gamla *anon*-nyckeln)
3. Klicka **Deploy**.

### 6. Testa
1. Öppna Vercel-länken, tryck **Create one** och skapa ett konto med e-post + lösenord. Med *Confirm email* avstängt skickas inget mejl. Är det påslaget behövs egen SMTP (t.ex. Resend), eftersom Supabase inbyggda mejltjänst bara skickar till projektets team och max 2 mejl i timmen.
2. Välj **Cinematic Shot**, skriv en prompt och tryck **Generate**. Efter 1–3 minuter dyker klippet upp och kan spelas.
3. Du får 10 credits vid start. Fler credits för test lägger du in i **SQL Editor**:
   ```sql
   select public.grant_credits(id, 100, 'admin_adjustment', 'test-' || now())
   from auth.users where email = 'din@mail.se';
   ```

**På webben fungerar inte:** köp, Apple-inloggning och "spara till Bilder" (webben visar *Download* i stället). Det testas i en TestFlight-build, se nedan.

---

## iOS-appen (TestFlight / App Store)

Kräver en Mac, eller EAS Build från GitHub.

```bash
cd app
cp .env.example .env          # Supabase-URL + publishable key + RevenueCat-nyckel
npm install
npx eas-cli@latest build --profile development --platform ios   # dev build (RevenueCat funkar inte i Expo Go)
npm run build:prod && npm run submit                             # TestFlight
```

**Auth:**
- Under **Authentication → Providers → Apple**, slå på och ange bundle id `se.aetossystems.videoapp` som *Client ID*. Native-inloggning behöver ingen secret.
- Byt bundle id i `app/app.json` om du vill ha ett annat.

**Köp (App Store Connect + RevenueCat):**
1. Skapa `credits_100` och `credits_550` (*Consumable*) samt `pro_monthly` (*Auto-renewable subscription*).
2. Lägg in samma produkter i RevenueCat och skapa ett **Offering** (default) med tre paket.
3. Under RevenueCat → **Integrations → Webhooks**:
   - URL: `https://<ref>.supabase.co/functions/v1/revenuecat-webhook`
   - Authorization header: värdet du får fram i **SQL Editor** med
     `select decrypted_secret from vault.decrypted_secrets where name = 'revenuecat_webhook_auth';`
4. Skicka ett **Test event** och kolla att det syns i tabellen `revenuecat_events`.
5. Andra produkt-id:n eller credit-mängder ändrar du i tabellen `products`.

Byt ut ikon och splash i `app/assets/`. Det som ligger där nu är Expos mallbilder.

## Med terminal (alternativ till steg 3–4)

```bash
npx supabase login
npx supabase link --project-ref <ref>
npx supabase db push --remote
cp supabase/functions/.env.example supabase/functions/.env    # fyll i FAL_KEY
./scripts/set-secrets.sh          # secrets + cron-koppling
npx supabase functions deploy --use-api
```

---

## Repo

```
videoapp/
├─ app/                         Expo-appen (expo-router, src/app = skärmar)
│  ├─ src/app/                  login, (tabs)/index|library|account, create/[presetId], job/[id], store
│  ├─ src/lib/                  supabase, api, upload, media(+web), purchases, dialog, jobs, format, env
│  ├─ src/providers/            auth + data (realtime, per användare)
│  ├─ app.json  eas.json  .env.example
├─ supabase/
│  ├─ config.jsonc              5 funktioner, verify_jwt=false (auth sker i koden)
│  ├─ migrations/               schema · logik · RLS · storage · realtime+cron · katalog · cron-konfig
│  └─ functions/                _shared/ + generate, fal-webhook, reconcile-jobs, revenuecat-webhook, delete-account
├─ tests/db/                    logiktester mot riktig Postgres (90+ kontroller)
├─ tests/web/                   webbläsartest av webbygget mot mockad backend
├─ scripts/                     test-db.sh · set-secrets.sh
├─ vercel.json                  bygger app/ som webbsida
└─ .github/workflows/           ci.yml (alla tester) · deploy-backend.yml (hela backenden)
```

## Så funkar det

**Credits kan inte fuskas eller dubbeldras**
- Alla ändringar går genom `apply_credit_delta()`, som låser profilraden. Ledgern är append-only och har unika index per köp-event, per jobb-debitering och per refund.
- Appen kan bara *läsa*. Funktionerna kan bara köras av `service_role`.
- `generate` tar en `idempotency_key`, så ett nytt försök efter nätverksfel ger samma jobb utan ny debitering.
- Testat: två samtidiga begäran med saldo för bara ett jobb ger exakt ett jobb.

**Jobb blir alltid klara eller återbetalas**
- Webhook från fal är den snabba vägen.
- `reconcile-jobs` körs varje minut och hämtar missade resultat. Jobb över 30 minuter avbryts och återbetalas, och jobb som fastnat i "pending" återbetalas.
- En lease i databasen gör att webhooken och cron aldrig behandlar samma jobb samtidigt. Misslyckade jobb återbetalas exakt en gång.

**Säkerhet**
- Webhooks från fal kontrolleras i tre steg: HMAC-token per jobb, Ed25519-signatur och matchande request_id.
- RevenueCat-anrop kontrolleras med Authorization-headern. Varje event behandlas en gång, och vid refund tas credits tillbaka.
- fal-nyckeln skickas bara till fal:s domäner.
- Moderering i tre lager: blocklista, OpenAI och fal:s safety checker, som alltid är påslagen.
- Privata buckets med signerade URL:er. Uppladdade foton raderas efter 30 dagar.
- Konton kan raderas i appen (Apple-krav).

**Inställningar utan deploy:** tabellen `app_config` styr signup-bonus, dagsgränser, max antal samtidiga jobb, timeout och hur länge input sparas.

## Presets

En preset består av modell, fasta parametrar, en promptmall med `{{prompt}}` och ett pris i credits. Användaren kan bara fylla i prompt och bild, så ingen kan välja en dyr modell till ett billigt pris. Du ändrar presets direkt i **Table Editor → presets**:

| fält | exempel |
|---|---|
| `model` | `minimax/h3-max-turbo/image-to-video` |
| `params` | `{"duration": 5, "resolution": "768P", "prompt_expansion_mode": "balanced"}` |
| `prompt_template` | `{{prompt}}. The camera slowly pushes in…` |
| `credit_cost` / `provider_cost_usd` | `8` / `0.20` |
| `thumbnail_url`, `preview_video_url` | ladda upp i bucket `assets` (publik) |

## Tester

`ci.yml` kör allt detta vid varje push. Status syns under fliken **Actions**.

```bash
./scripts/test-db.sh            # migrations + 90+ kontroller mot tom Postgres
deno task test:functions        # 24 tester: signaturer, finalize-flöden, RevenueCat-logik
cd app && npm run typecheck && npm run lint
python3 -I tests/web/smoke.py app/dist /tmp/shots   # webbläsartest (efter expo export -p web)
```

## Felsökning
- **"Email address not authorized" eller inget mejl:** använd e-posten till ditt Supabase-konto, eller lägg in egen SMTP.
- **Jobb fastnar på "Generating":** titta i Supabase → Edge Functions → Logs (sök `job.`). Kör sedan **Deploy backend** igen. Sista steget varnar om cron saknas.
- **`fal_webhook.bad_signature` i loggen:** lägg till `FAL_VERIFY_SIGNATURE=false` under Supabase → Edge Functions → Secrets. Jobben blir ändå klara via reconcilern.
- **Köp ger inga credits:** titta i `revenuecat_events.outcome`.
- **Vit sida på Vercel:** kontrollera att de två `EXPO_PUBLIC_*`-variablerna finns och gör en ny deploy. De bakas in vid bygget.

## Nästa steg (inte byggt än)
Push-notis när en video är klar · egen SMTP för riktiga användare · bonus per enhet (mot gratis-credit-farmning) · thumbnails för videor · Android-testning · admin-vy för presets.
