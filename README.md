# FGC TV

A minimal web app that endlessly shuffles and auto-plays the latest **500 non-Short uploads** from [`@TampaNeverSleeps`](https://www.youtube.com/@TampaNeverSleeps) using the YouTube IFrame Player API.

## Run Locally

```bash
pip install -r requirements.txt
python app.py
```

Open **http://127.0.0.1:5000** in your browser. Playback auto-starts immediately (muted initially per browser autoplay rules—click **Click to Unmute** once).

## Deploy to Azure App Service (Free `F1` Tier — $0/month)

### Option 1: Deploy via Azure CLI (Fastest)

1. Install and log in to the [Azure CLI](https://learn.microsoft.com/en-us/cli/azure/install-azure-cli):
   ```bash
   az login
   ```
2. From the `FGC TV` folder, deploy straight to a **Free (`F1`)** Linux Python App Service (pick a unique app name):
   ```bash
   az webapp up --name fgctv-yourname --resource-group fgctv-rg --sku F1 --runtime "PYTHON:3.12" --os-type Linux
   ```
3. Open `https://fgctv-yourname.azurewebsites.net`.

### Option 2: Deploy via GitHub + Azure Portal (No CLI Needed)

1. Push this folder to a GitHub repository.
2. In the [Azure Portal](https://portal.azure.com/), click **Create a resource → Web App**:
   - **Publish:** Code
   - **Runtime stack:** Python 3.12
   - **Operating System:** Linux
   - **Pricing plan:** **Free F1** ($0/month)
   - **Monitoring (Application Insights):** Off (keep it $0)
3. After creation, open **Deployment Center**, connect your GitHub repo, and save. Azure will build and start the app automatically via `gunicorn`.

### If YouTube Blocks Azure's Cloud IP (Optional Free API Key)

YouTube occasionally rate-limits direct page fetches from cloud datacenter IPs. If `/api/videos` returns a 502 error on Azure:

1. Create a free **YouTube Data API v3** key in [Google Cloud Console](https://console.cloud.google.com/) (free tier: 10,000 quota units/day; FGC TV uses ~250–500/day).
2. In Azure Portal → your Web App → **Settings → Environment variables**, add:
   - **Name:** `YOUTUBE_API_KEY`
   - **Value:** `<your-api-key>`
3. Click **Apply** and restart the Web App. FGC TV will automatically switch to the official YouTube Data API v3 (and still exclude Shorts).

## Smoke Test

```bash
python test_smoke.py
```
