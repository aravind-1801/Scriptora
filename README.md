# SCRIPTORA

**Screenplay Development & Pre-production Platform**

SCRIPTORA is a web-based application for screenplay development and production preparation. It combines a dedicated screenplay editor with tools for narrative analysis, pre-production management and storyboard development.

---

## Overview

SCRIPTORA provides an integrated environment for managing key stages of the screenwriting workflow, from drafting and screenplay analysis to visual development and production planning.

## Core Modules

| Module | Description |
|---|---|
| **Screenplay Editor** | Screenplay authoring, formatting, pagination and project management. |
| **Narrative Intelligence** | Tools for examining screenplay structure, scenes, characters, dialogue and pacing. |
| **Pre-production** | Screenplay-related production documentation and planning workflows. |
| **Storyboard Studio** | Visual shot development and storyboard organization. |

## Application

<!-- Insert verified application screenshots -->

## Technology

| Layer | Stack |
|---|---|
| Frontend | React, Vite |
| Backend | Python, FastAPI |
| Authentication & Database | Firebase |
| Object Storage | Supabase Storage |
| Frontend Hosting | GitHub Pages |
| Backend Hosting | Render |

## System Architecture

```text
                    SCRIPTORA
                        |
              +---------+---------+
              |                   |
          Web Client          API Server
         React / Vite         FastAPI
              |                   |
              +---------+---------+
                        |
             +----------+----------+
             |          |          |
          Firebase   Supabase   External
          Services   Storage    Services
```

## Repository Structure

```text
SCRIPTORA/
├── frontend/                   # Web application
├── backend/                    # API and server-side logic
├── docs/                       # Project documentation
│   └── ml/
│       └── phase_3/
├── scriptora_dataset/          # Local ML datasets (Git-ignored)
├── .gitignore
└── README.md
```

## Installation

### Requirements

- Git
- Node.js and npm
- Python 3.11

### Clone

```bash
git clone https://github.com/aravind-1801/Scriptora.git
cd Scriptora
```

### Frontend Setup

```bash
cd frontend
npm install
npm run dev
```

Configure the required variables using the provided `.env.example`.

### Backend Setup

```bash
cd backend
python -m venv .venv
```

Activate the virtual environment.

**Windows**
```powershell
.venv\Scripts\activate
```

**Linux / macOS**
```bash
source .venv/bin/activate
```

Install dependencies:

```bash
pip install -r requirements.txt
```

Configure the backend environment using its `.env.example` file. Start the API using the configured backend entry point.

## Development Status

SCRIPTORA is under active development.

| Component | Status |
|---|---|
| Screenplay Editor | Available |
| Narrative Intelligence | Available; ongoing development |
| Pre-production | Available |
| Storyboard Studio | Ongoing development |
| AI Assistant | Planned |
| Real-time Collaboration | Planned |

## Machine Learning

The project includes a dedicated research track focused on screenplay understanding and narrative intelligence.

Dataset engineering and validation have been completed. Baseline model development and evaluation are the next stage.

Research documentation is maintained in [`docs/ml/phase_3/`](docs/ml/phase_3/).

Datasets are maintained separately and excluded from the public repository. Their individual licensing and usage restrictions apply.

## License

See [LICENSE](LICENSE) for the software license. Third-party datasets, models and services remain subject to their respective terms.

---

**Source Code:** [github.com/aravind-1801/Scriptora](https://github.com/aravind-1801/Scriptora)
