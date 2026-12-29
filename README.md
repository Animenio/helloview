# HelloView Native 3.2.0

Addon Stremio per riprodurre **contenuti autorizzati** direttamente nel player integrato, senza browser esterno. Supporta film e singoli episodi, con risposte native `streams[].url` per video HTTPS MP4/HLS; la compatibilità HLS dipende dal client.

La versione precedente puntava a pagine web tramite `externalUrl`. Non è possibile convertire una pagina HTML in un video semplicemente cambiando la proprietà. La versione 3.2 non include scraping, estrazione di player terzi, proxy di contenuti o meccanismi di aggiramento delle protezioni. Occorre disporre di link video diretti che si è autorizzati a distribuire.

## Avvio

Richiede Node.js >= 18, senza dipendenze esterne.

```bash
npm test
npm start
```

Manifest: `http://localhost:7000/manifest.json`. Health check: `/healthz`.

### Collaudo nativo (modalità demo)

```bash
ENABLE_DEMO=true npm start
```

Su Windows PowerShell:

```powershell
$env:ENABLE_DEMO = "true"
npm start
```

Installa in Stremio `http://localhost:7000/manifest.json` sullo stesso dispositivo. La demo ha ID autonomo `com.eugenio.helloview.native.demo` e cataloghi "HelloView Native — Film" e "HelloView Native — Serie TV", senza sovrascrivere l'addon precedente.

La 3.2 usa il resolver HLS dinamico con un provider demo in-process (risposta simulata, cache e rinnovo reali), mantenendo identificatori, URL e gruppi di riproduzione della 3.0.1 e della 3.1. Le tre clip originali create per il collaudo sono MP4/H.264, 320×180, 75 secondi, senza audio. In 3.0.1 sono disponibili anche come **HLS VOD** (H.264 + AAC silenzioso, MPEG-TS, 5 segmenti indipendenti da 15 secondi, playlist M3U8 con MIME dedicato). Ogni film/episodio ha due sorgenti visibili, HLS e MP4, con gruppi di riproduzione separati per mantenere il trasporto scelto nella serie. Le clip contengono un timer visibile e supportano richieste HTTP Range per verificare seek. Per rigenerare le playlist a partire dai file originali: `bash scripts/generate-hls.sh` (richiede FFmpeg). Per un server remoto imposta `PUBLIC_BASE_URL` con l'origine HTTPS del servizio; su Render viene utilizzata automaticamente `RENDER_EXTERNAL_URL` se presente.

Checklist manuale client (non sostituita dai test automatici):
1. Aprire il film di prova, selezionare **HelloView Native Demo — HLS** e verificare l'apertura del player nativo senza browser.
2. Avanzare al secondo 45 e verificare il corretto seek.
3. Guardare fino a circa 00:45, uscire e controllare il comportamento di "Continua a guardare" alla riapertura.
4. Aprire la serie, riprodurre i due episodi distinti in HLS e verificare la transizione automatica al successivo, sempre in HLS. Eseguire anche un controllo di regressione selezionando MP4.
5. Ripetere sul client desktop e sul client TV/mobile di interesse.

L'addon restituisce ID stabili e URL distinti per episodio; il salvataggio del progresso e le funzionalità del player dipendono da Stremio, dal client e dall'account. Non vengono memorizzati dati personali nell'addon.

### Configurazione produzione

La modalità produzione è stream-only, mantiene l'ID `com.eugenio.vixsrc` per la migrazione e utilizza i metadati dei cataloghi già presenti in Stremio. Non richiede TMDB, non contiene chiavi API e non converte gli ID tramite chiamate remote: la sorgente registrata deve corrispondere direttamente all'ID ricevuto.

Imposta **una sola** tra:
- `AUTHORIZED_STREAMS_JSON`: un array JSON di sorgenti dirette autorizzate.
- `AUTHORIZED_STREAMS_FILE`: percorso locale di un file JSON con lo stesso formato; il file `authorized-streams.json` è ignorato da Git.

Esempio (URL e ID puramente dimostrativi, **non sono sorgenti reali**):

```json
[
  { "type": "movie", "id": "tt90000001", "url": "https://media.example.org/owned/movie.mp4", "name": "1080p" },
  { "type": "series", "id": "tt90000002:1:1", "url": "https://media.example.org/owned/episode-1.mp4", "name": "1080p", "bingeGroup": "my-series" },
  { "type": "series", "id": "tt90000002:1:2", "url": "https://media.example.org/owned/episode-2.m3u8", "name": "1080p", "bingeGroup": "my-series" }
]
```

Supporta anche `tmdb:123` per un film oppure `tmdb:123:1:2` per un episodio. Specificare tutte le forme di ID effettivamente utilizzate dal catalogo; possono essere registrate più qualità per lo stesso ID. Gli URL devono usare HTTPS, terminare in `.mp4` o `.m3u8`, ed essere realmente accessibili e compatibili con il client. Nessun fallback verso pagine web: un ID sconosciuto restituisce `{"streams":[]}`.

**Sicurezza:** gli endpoint dell'addon sono pubblici. Non includere URL con credenziali, token riservati o collegamenti privati a contenuti senza un'apposita architettura di autorizzazione. La chiave TMDB presente nella cronologia della versione precedente va revocata/rigenerata dal titolare.

### Modulo provider HLS (3.1)

Il modulo `lib/hls-providers.js` risolve film ed episodi da un inventario di playlist HLS **dirette, pubbliche e autorizzate**, senza scraping né richieste di rete dal server. La sua validazione viene riutilizzata dal resolver dinamico della 3.2. Non costituisce un'integrazione con VixSrc e non estrae link da player. La modalità demo ignora ogni sorgente esterna configurata.

Oltre alla configurazione legacy, puoi impostare **una sola** tra:
- `AUTHORIZED_HLS_PROVIDERS_JSON`: array JSON di provider.
- `AUTHORIZED_HLS_PROVIDERS_FILE`: file JSON equivalente (es. `authorized-hls-providers.json`, escluso da Git).

Esempio puramente illustrativo, con dominio e ID fittizi:

```json
[
  {
    "id": "my-studio",
    "name": "My Studio",
    "origins": ["https://media.example.org"],
    "streams": [
      {
        "type": "movie",
        "id": "tt90000001",
        "url": "https://media.example.org/movie/master.m3u8"
      },
      {
        "type": "series",
        "id": "tmdb:900002:1:1",
        "url": "https://media.example.org/series/e01/master.m3u8",
        "rendition": "1080p",
        "subtitles": [
          { "id": "italian", "lang": "ita", "url": "https://media.example.org/series/e01/it.vtt" }
        ]
      },
      {
        "type": "series",
        "id": "tmdb:900002:1:2",
        "url": "https://media.example.org/series/e02/master.m3u8",
        "rendition": "1080p"
      }
    ]
  }
]
```

- **Compatibilità:** le sorgenti HLS dei provider precedono quelle legacy; URL duplicati vengono eliminati. Il vecchio registro MP4/HLS resta supportato e gli ID sconosciuti non hanno fallback.
- **Autoplay:** gruppo di riproduzione stabile per provider, serie e rendition; per più qualità usa rendition distinte (default `auto`). L'eventuale selezione adattiva di qualità/audio nella master playlist è gestita dal client Stremio.
- **Sicurezza:** gli URL devono appartenere esattamente a una delle origini HTTPS dichiarate, terminare in `.m3u8` (o `.vtt`/`.srt` per sottotitoli), senza credenziali, query o frammenti. Il modulo non inoltra header, non fa proxy, non effettua richieste upstream e non accetta URL dall'utente via HTTP. La configurazione è validata all'avvio, non prova l'effettiva disponibilità dei media.
- **Prerequisito:** il titolare del provider deve consentire la distribuzione e l'uso dei link diretti da Stremio; il server dei media deve servire playlist e segmenti accessibili al client, con MIME/CORS e autorizzazione appropriati. Non pubblicare link privati. Il modulo dinamico 3.2 è descritto di seguito; API con contratti differenti richiedono un adattatore autorizzato dedicato.
- I sottotitoli configurati sono restituiti come oggetti Stremio; audio, sottotitoli, adattamento di qualità e ripresa effettiva dipendono dal client e dalla sorgente. Le clip sintetiche attuali non collaudano qualità adattiva, dialoghi o sottotitoli reali.

### Resolver HLS dinamico (3.2)

`lib/dynamic-hls.js` aggiunge un contratto generico per API **ufficiali/autorizzate** che risolvono ID censiti in playlist HLS dirette pubblicabili. Non è un estrattore, non accede a pagine player, non aggira controlli, non fa proxy dei video e non include un'integrazione con VixSrc o CinePro. Il codice non deriva da implementazioni di terzi.

Esempio puramente illustrativo (domini e ID fittizi). Imposta una sola tra `AUTHORIZED_DYNAMIC_HLS_JSON` e `AUTHORIZED_DYNAMIC_HLS_FILE` (es. `authorized-dynamic-hls.json`, ignorato da Git):

```json
[
  {
    "id": "my-studio-api",
    "name": "My Studio",
    "endpoint": "https://api.example.org/playback/resolve",
    "origins": ["https://media.example.org"],
    "mediaIds": [
      { "type": "movie", "id": "tt90000001" },
      { "type": "series", "id": "tmdb:900002:1:1" },
      { "type": "series", "id": "tmdb:900002:1:2" }
    ],
    "timeoutMs": 2500,
    "maxTtlSeconds": 60
  }
]
```

Per ogni ID esplicitamente autorizzato, il resolver chiama l'endpoint HTTPS configurato con una richiesta GET e i parametri `type` e `id`. Il contratto atteso (esempio per un film) è:

```json
{
  "type": "movie",
  "id": "tt90000001",
  "ttlSeconds": 45,
  "streams": [
    {
      "url": "https://media.example.org/movie/master.m3u8",
      "rendition": "1080p",
      "subtitles": [
        { "id": "italian", "lang": "ita", "url": "https://media.example.org/movie/it.vtt" }
      ]
    }
  ]
}
```

- **Cache e rinnovo:** cache in memoria per provider/ID, durata limitata dalla configurazione (1–300 secondi); il rinnovo avviene alla successiva richiesta dopo la scadenza. La cache non rinnova una sessione di visione già aperta. Le playlist devono continuare a essere pubblicamente accessibili e autorizzate per l'intera durata richiesta dal client. Le richieste simultanee per il medesimo ID condividono il lookup; massimo otto lookup distinti concorrenti e 256 voci in cache per provider.
- **Resilienza:** timeout tra 100 e 5.000 ms, limite risposta JSON 128 KiB, massimo 16 stream per risposta e fino a otto provider dinamici. Un errore non riutilizza una sorgente scaduta: il provider ritorna temporaneamente nessun risultato e le fonti statiche/legacy rimangono disponibili. Una risposta 404 è trattata come assenza di sorgenti.
- **Sicurezza:** la destinazione API è impostata dall'amministratore, senza URL inseriti dal client e senza redirect; solo ID presenti nell'inventario configurato vengono interrogati. Il provider deve essere affidabile e autorizzato. La validazione verifica la coerenza di tipo/ID e lo schema; gli URL diretti HLS/sottotitoli devono avere un'origine HTTPS dichiarata, senza credenziali, query o frammenti. Non accetta header di riproduzione arbitrari o proxy. Non pubblica link privati. Se l'API ufficiale necessita di autenticazione server-to-server, si può configurare il nome `tokenEnv` di una variabile d'ambiente (es. `STUDIO_API_TOKEN`): il valore non viene scritto nella configurazione, nei log o nella risposta Stremio. Non inviare segreti in chat o nel repository.
- **Compatibilità:** precedenza dinamici, poi provider statici e registro legacy. Deduplica per URL, gruppi autoplay stabili per provider, serie e rendition; cataloghi, media e gruppi della demo invariati.
- **Collaudo:** la demo 3.2 utilizza un resolver in-process che genera la risposta di esempio per i nostri tre video originali, senza servizi upstream. I test automatizzati esercitano il trasporto HTTP con risposte simulate, la scadenza della cache, il cambio di URL, il rinnovo, la concorrenza, il fallimento e la validazione. Non dimostrano l'accessibilità di un fornitore esterno reale.

## Render: staging prima del deploy

La versione 2 rimane online fino al collaudo e alla configurazione effettiva delle sorgenti autorizzate.
Per provare la demo senza sovrascriverla, creare un servizio di staging sulla branch della versione 3 (oppure eseguirla in locale) con:
- Build: `npm install`
- Start: `npm start`
- Health check: `/healthz`
- Environment: `ENABLE_DEMO=true`

Il manifest HTTPS di staging permette di installare l'addon demo. In produzione, impostare `ENABLE_DEMO=false` (o rimuoverlo), configurare le sorgenti e distribuire solo dopo il collaudo. Il piano Free può impiegare tempo a riattivarsi dopo inattività.

## Protocollo e test

- `GET /manifest.json`: manifest Stremio.
- `GET /stream/{movie|series}/{id}.json`: fonti native dirette.
- Solo demo: cataloghi, metadati dei video, media MP4 e HLS con Range; `/demo-media/hls/{movie|episode-1|episode-2}/index.m3u8` serve playlist VOD e relativi segmenti TS. In produzione queste risorse non sono accessibili.
- `GET /healthz`: stato e versione senza dati sensibili.
- CORS e convalida rigida di ID e configurazione.

`npm test`: 35 test di integrazione HTTP e validazione, senza richieste a servizi video esterni. Il test copre manifest, film, episodi, IMDb/TMDB, ID errati, configurazione non valida, cataloghi demo, Range e preflight, playlist HLS VOD, segmenti MPEG-TS e isolamento delle risorse HLS dalla modalità produzione; verifica anche risoluzione provider, precedenza/deduplica, gruppi per qualità e serie, sottotitoli, configurazione JSON/file e rifiuto di origini non autorizzate; include 15 test del resolver dinamico simulato.

Riferimento: [Stremio Addon Protocol](https://github.com/Stremio/stremio-addon-sdk/blob/master/docs/protocol.md) e [Stream Object](https://github.com/Stremio/stremio-addon-sdk/blob/master/docs/api/responses/stream.md).

### HelloView 4.1 — embedded-player adapter fixture (demo only)

`/adapter-demo/status` and `/adapter-demo/console` provide an additive test fixture for the separate WebView2 4.1 branch. The embedded player sends read-only `PLAYER_EVENT` playback telemetry of our three original synthetic clips. Its additional `HV_DEMO_COMMAND` protocol (four discrete relative jumps and pause) is implemented by this fixture, not provided or claimed by VixSrc. The browser console persists only its own synthetic VOD positions locally. The script and CSP are shared verbatim with the Windows branch; only the public fixture URLs may be framed. No VixSrc media is accessed, no live third-party media integration or Stremio cloud account syncing is implemented in the adapter. The existing 3.2 manifest, stream routes, native playback, and production configuration remain unchanged. The new routes are disabled when `ENABLE_DEMO` is false. Run `npm test` to verify the additional HTTP and player-command contracts.

### 4.2 — handoff of the existing external-player link

The demo catalog additionally returns an `externalUrl` stream for each of the
three original silent fixtures. Its URL is the existing fixed
`/adapter-demo/player?clip=…&startAt=0` page. The two native HLS/MP4 options
retain their original URLs and order. The 4.2 experimental Stremio Web host
can select this link internally, without deriving a media URL or extracting
a playlist; stock Stremio may still open it externally. This entry exists
only for the original demo IDs and only in demo mode. No new production
provider, VixSrc integration, or third-party media route is introduced.
