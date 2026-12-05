---
name: converting-cms
description: Converte in un file Excel (.xlsx) il risultato dei tool MCP get_all_content_types, get_content_types_uid e create_content_type. Usala ogni volta che uno di questi tre tool viene chiamato e l'utente vuole il risultato come file, un export, un foglio di calcolo o un report. La risposta finale contiene solo il percorso del file e un breve recap.
---

# MCP content types → xlsx

Questa skill dice come trasformare in un file Excel l'output di tre tool del server MCP:

| Tool | Cosa restituisce | Fogli generati |
|---|---|---|
| `get_all_content_types` | elenco dei content type | `ContentTypes` (una riga per content type) |
| `get_content_types_uid` | dettaglio di un content type | `Dettaglio` (campo/valore) + `Attributi` (una riga per attributo) |
| `create_content_type` | esito della creazione | `Risultato` (campo/valore) + `Attributi` |

La conversione è fatta dallo script `scripts/convert_to_xlsx.js`. Non costruire il file a mano e non riscrivere la logica altrove.

## Workflow

### 1. Chiama il tool MCP

Chiama il tool richiesto con i parametri che l'utente ha indicato. Se `create_content_type` richiede parametri che l'utente non ha dato, chiedili prima di chiamarlo: è un'operazione di scrittura.

Se il tool restituisce un errore, **non generare nessun file**. Riporta l'errore all'utente in una frase.

### 2. Salva il risultato in un file JSON

Scrivi la risposta del tool in `/home/claude/<nome_tool>_input.json` (per esempio con `create_file`).

- Copia il JSON **integralmente e senza modifiche**: niente riassunti, niente campi omessi, niente "...", niente correzioni.
- Va bene sia il JSON puro sia la risposta MCP con `content[].text`: lo script gestisce entrambi.
- Se il risultato è troppo lungo per essere riprodotto fedelmente, **non approssimare**. Dillo all'utente e proponi di restringere la richiesta (per esempio usando `get_content_types_uid` su un singolo uid).

### 3. Prepara l'ambiente (solo se serve)

Lo script richiede il modulo `exceljs`. Verifica:

```bash
cd /home/claude && node -e "require('exceljs')" 2>/dev/null || npm install exceljs
```

Se `npm install` fallisce per mancanza di rete, dillo all'utente: in questo ambiente la skill non può produrre il file. Non ripiegare su altri formati senza chiedere.

### 4. Esegui lo script

```bash
cd /home/claude && node <cartella-skill>/scripts/convert_to_xlsx.js \
  --tool <nome_tool> \
  --input /home/claude/<nome_tool>_input.json \
  --output /mnt/user-data/outputs/<nome_tool>_<AAAAMMGG-HHMM>.xlsx
```

- `--tool` è uno tra `get_all_content_types`, `get_content_types_uid`, `create_content_type`.
- Il nome del file deve essere descrittivo (con data e ora) per non sovrascrivere export precedenti. Per `get_content_types_uid` e `create_content_type` puoi aggiungere l'uid, ripulito dai caratteri speciali.
- Lo script stampa su stdout un JSON con `output` (percorso), `sheets` (nome, righe, colonne) e `recap` (numero di elementi, esempi, esito). **Usa questo JSON per il recap**, senza rileggere il file xlsx.
- Se stampa `"ok": false`, leggi `error`, correggi la causa (JSON troncato, tool sbagliato, modulo mancante) e riprova una volta. Se fallisce ancora, spiega il problema all'utente.

### 5. Rendi il file disponibile

Se è disponibile lo strumento `present_files`, chiamalo con il percorso del file così l'utente può scaricarlo.

### 6. Rispondi

La risposta finale contiene **solo**:

1. il percorso del file xlsx creato;
2. un recap di 1–3 frasi su ciò che il tool ha restituito.

Niente tabelle, niente elenco dei campi, niente spiegazioni del procedimento, niente riproposizione del JSON. Scrivi nella lingua dell'utente.

Contenuto del recap, in base al tool:

- `get_all_content_types`: quanti content type, e i primi nomi o uid (`recap.count`, `recap.examples`).
- `get_content_types_uid`: uid del content type e numero di attributi, con i primi nomi (`recap.identifier`, `recap.attributes_count`, `recap.attributes_examples`).
- `create_content_type`: esito (`recap.success`/`recap.message`), uid creato e numero di attributi.

Esempio di risposta:

> `/mnt/user-data/outputs/get_all_content_types_20261205-1430.xlsx`
> Il server ha restituito 12 content type (tra cui `api::article.article`, `api::author.author`, `api::category.category`), riportati nel foglio `ContentTypes`.

## Cose da non fare

- Non modificare, filtrare o "ripulire" i dati prima della conversione.
- Non inventare valori mancanti: se un campo non c'è nel JSON, resta vuoto.
- Non dichiarare che un content type è stato creato se `create_content_type` ha restituito un errore.
- Non incollare nella risposta il contenuto del file.