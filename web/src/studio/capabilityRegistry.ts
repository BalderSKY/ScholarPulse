import type {
  CapabilityActionSpec,
  CapabilityFieldSpec,
  CapabilitySpec,
  PermissionRiskTier,
} from './contracts';

const SECRET_KEY_RE = /(api[_-]?key|token|secret|password|credential|auth|byok|deepl|github[_-]?pat)/i;

const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

export const CAPABILITY_REGISTRY: readonly CapabilitySpec[] = [
  {
    name: 'search_local_intel',
    domain: 'intel',
    summary: 'Search local workspace intel items by keyword, channel type, or limit.',
    defaultRiskTier: 'L0_READ',
    actions: [
      {
        action: 'execute',
        summary: 'Search local items',
        riskTier: 'L0_READ',
        undoable: false,
        fields: [
          { name: 'query', type: 'string', description: 'Optional search keyword' },
          {
            name: 'itemType',
            type: 'enum',
            enumValues: ['all', 'paper', 'repo', 'blog', 'discussion'],
            description: 'Optional item channel',
          },
          { name: 'limit', type: 'number', min: 1, max: 30, description: 'Max items (1-30)' },
        ],
      },
    ],
  },
  {
    name: 'read_item_anatomy',
    domain: 'intel',
    summary: 'Read Method/Experiments/Results/References excerpt of a local paper or repo.',
    defaultRiskTier: 'L0_READ',
    actions: [
      {
        action: 'execute',
        summary: 'Read local item anatomy',
        riskTier: 'L0_READ',
        undoable: false,
        fields: [
          { name: 'paperId', type: 'string', required: true, description: 'Local paper or repo ID' },
          { name: 'question', type: 'string', description: 'Optional focus question' },
        ],
      },
    ],
  },
  {
    name: 'read_user_profile',
    domain: 'intel',
    summary: 'Read user bookmarks, read count, mastered nodes, and ranking weights.',
    defaultRiskTier: 'L0_READ',
    actions: [
      {
        action: 'execute',
        summary: 'Read user profile',
        riskTier: 'L0_READ',
        undoable: false,
        fields: [],
      },
    ],
  },
  {
    name: 'search_academic',
    domain: 'intel',
    summary: 'Verify external prerequisite papers via Semantic Scholar / arXiv API.',
    defaultRiskTier: 'L0_READ',
    actions: [
      {
        action: 'execute',
        summary: 'Verify external paper',
        riskTier: 'L0_READ',
        undoable: false,
        fields: [
          { name: 'query', type: 'string', required: true, description: 'Title or arXiv ID' },
        ],
      },
    ],
  },
  {
    name: 'federated_deep_search',
    domain: 'intel',
    summary:
      'Run a federated local + multi-source academic search (supports natural language or boolean AND/OR/NOT, authors, journals, citations, year, OA) and optionally generate a cited Deep Research synthesis + comparison matrix + Mermaid mindmap.',
    defaultRiskTier: 'L0_READ',
    actions: [
      {
        action: 'execute',
        summary: 'Federated search & deep research synthesis',
        riskTier: 'L0_READ',
        undoable: false,
        fields: [
          { name: 'query', type: 'string', required: true, description: 'Natural language intent or boolean query' },
          {
            name: 'mode',
            type: 'enum',
            enumValues: ['fast', 'deep'],
            description: 'fast = ranked hits list; deep = cited review + comparison matrix + mindmap',
          },
          { name: 'oaOnly', type: 'boolean', description: 'Require in-app Open Access full text' },
          { name: 'minCitations', type: 'number', min: 0, max: 100000, description: 'Minimum citation count' },
          { name: 'yearFrom', type: 'number', min: 1990, max: 2035, description: 'Minimum publication year' },
        ],
      },
    ],
  },
  {
    name: 'citation_snowball',
    domain: 'intel',
    summary:
      'Expand forward citations (cited-by) and backward references for a seed paper via OpenAlex citation graph and cache discovered papers locally.',
    defaultRiskTier: 'L0_READ',
    actions: [
      {
        action: 'execute',
        summary: 'Expand forward & backward citations',
        riskTier: 'L0_READ',
        undoable: false,
        fields: [
          { name: 'title', type: 'string', required: true, description: 'Seed paper title' },
          { name: 'doi', type: 'string', description: 'Optional seed DOI for exact match' },
          { name: 'limit', type: 'number', min: 3, max: 15, description: 'Max papers per direction' },
        ],
      },
    ],
  },
  {
    name: 'import_arxiv_paper',
    domain: 'intel',
    summary: 'Fetch an external arXiv paper into local workspace storage and open it.',
    defaultRiskTier: 'L2_WRITE',
    actions: [
      {
        action: 'execute',
        summary: 'Import arXiv paper',
        riskTier: 'L2_WRITE',
        undoable: false,
        fields: [
          { name: 'arxivId', type: 'string', required: true, description: 'arXiv ID or URL' },
        ],
      },
    ],
  },
  {
    name: 'verify_pubmed',
    domain: 'intel',
    summary: 'Verify a biomedical article by PMID, PMCID, DOI, or clinical title via Europe PMC / PubMed.',
    defaultRiskTier: 'L0_READ',
    actions: [
      {
        action: 'execute',
        summary: 'Verify biomedical paper',
        riskTier: 'L0_READ',
        undoable: false,
        fields: [
          { name: 'query', type: 'string', required: true, description: 'PMID, PMCID, DOI, or title' },
        ],
      },
    ],
  },
  {
    name: 'import_pmid_or_doi',
    domain: 'intel',
    summary: 'Import an open-access biomedical paper by PMID/PMCID/DOI and open it.',
    defaultRiskTier: 'L2_WRITE',
    actions: [
      {
        action: 'execute',
        summary: 'Import biomedical paper',
        riskTier: 'L2_WRITE',
        undoable: false,
        fields: [
          { name: 'identifier', type: 'string', required: true, description: 'PMID, PMCID, or DOI' },
        ],
      },
    ],
  },
  {
    name: 'fetch_web_images',
    domain: 'intel',
    summary:
      'Fetch public HTTPS raster images from a webpage/arXiv paper URL or search open-licensed scientific figures on Wikimedia Commons, returning an image_gallery block.',
    defaultRiskTier: 'L0_READ',
    actions: [
      {
        action: 'extract_from_url',
        summary: 'Extract raster figures and captions from a public HTTPS webpage or arXiv paper URL',
        riskTier: 'L0_READ',
        undoable: false,
        fields: [
          { name: 'url', type: 'string', required: true, description: 'Public https:// webpage, arXiv URL, or image URL' },
          { name: 'maxImages', type: 'number', min: 1, max: 12, description: 'Max images to extract (1-12)' },
        ],
      },
      {
        action: 'search_open_media',
        summary: 'Search open-licensed scientific/technical images on Wikimedia Commons by keyword',
        riskTier: 'L0_READ',
        undoable: false,
        fields: [
          { name: 'query', type: 'string', required: true, description: 'Image search keywords (English works best for scientific diagrams)' },
          { name: 'maxImages', type: 'number', min: 1, max: 12, description: 'Max images to return (1-12)' },
        ],
      },
    ],
  },
  {
    name: 'upsert_knowledge_tree',
    domain: 'ui',
    summary: 'Open and generate a prerequisite knowledge tree for a paper or topic.',
    defaultRiskTier: 'L1_UI',
    actions: [
      {
        action: 'execute',
        summary: 'Open knowledge tree',
        riskTier: 'L1_UI',
        undoable: false,
        fields: [
          { name: 'paperId', type: 'string', description: 'Optional local paper ID' },
          { name: 'topic', type: 'string', description: 'Optional topic name' },
        ],
      },
    ],
  },
  {
    name: 'save_research_note',
    domain: 'studio',
    summary: 'Append concise takeaways to a paper note.',
    defaultRiskTier: 'L2_WRITE',
    actions: [
      {
        action: 'execute',
        summary: 'Append paper note',
        riskTier: 'L2_WRITE',
        undoable: false,
        fields: [
          { name: 'paperId', type: 'string', required: true, description: 'Paper ID' },
          { name: 'appendText', type: 'string', required: true, description: 'Takeaway text to append' },
        ],
      },
    ],
  },
  {
    name: 'control_ui',
    domain: 'ui',
    summary: 'Control live mobile UI (filter feed, open paper, adjust reader, navigate routes).',
    defaultRiskTier: 'L1_UI',
    actions: [
      {
        action: 'feed_control',
        summary: 'Filter or re-rank feed',
        riskTier: 'L1_UI',
        undoable: false,
        fields: [
          { name: 'itemType', type: 'enum', enumValues: ['all', 'paper', 'repo', 'blog', 'discussion'], description: 'Channel filter' },
          { name: 'timeTab', type: 'enum', enumValues: ['today', 'trending', 'month', 'all'], description: 'Time window' },
          { name: 'date', type: 'string', description: 'ISO date YYYY-MM-DD' },
          { name: 'tag', type: 'string', description: 'Tag filter' },
          { name: 'search', type: 'string', description: 'Search string' },
          { name: 'unreadOnly', type: 'boolean', description: 'Unread filter' },
          { name: 'rankingPreset', type: 'enum', enumValues: ['balanced', 'resonance', 'academic', 'opensource'], description: 'Ranking preset' },
          { name: 'translateTitles', type: 'boolean', description: 'Auto-translate feed titles' },
          { name: 'openWeightTuner', type: 'boolean', description: 'Open 5-factor tuner' },
          { name: 'focusTopicId', type: 'string', description: 'Topic lens ID' },
        ],
      },
      {
        action: 'open_paper',
        summary: 'Open paper reader',
        riskTier: 'L1_UI',
        undoable: false,
        fields: [
          { name: 'paperId', type: 'string', required: true, description: 'Paper ID' },
          { name: 'headingId', type: 'string', description: 'Optional heading anchor' },
        ],
      },
      {
        action: 'reader_control',
        summary: 'Adjust reader mode/theme/font',
        riskTier: 'L1_UI',
        undoable: false,
        fields: [
          { name: 'bilingualMode', type: 'enum', enumValues: ['original', 'bilingual', 'zh'], description: 'Bilingual mode' },
          { name: 'fontSize', type: 'enum', enumValues: ['S', 'M', 'L'], description: 'Font size' },
          { name: 'theme', type: 'enum', enumValues: ['tactical', 'light', 'sepia', 'oled'], description: 'App theme' },
          { name: 'headingId', type: 'string', description: 'Scroll to heading' },
        ],
      },
      {
        action: 'open_map',
        summary: 'Open knowledge map',
        riskTier: 'L1_UI',
        undoable: false,
        fields: [
          { name: 'paperId', type: 'string', description: 'Optional paper ID' },
          { name: 'topic', type: 'string', description: 'Optional topic' },
        ],
      },
      {
        action: 'navigate',
        summary: 'Navigate to app route',
        riskTier: 'L1_UI',
        undoable: false,
        fields: [
          { name: 'path', type: 'string', required: true, description: 'Target route (/, /studio, /library, /settings, /map)' },
        ],
      },
    ],
  },
  {
    name: 'manage_sources',
    domain: 'studio',
    summary: 'Manage workspace intel sources (list, toggle, add_rss, remove, fetch_now).',
    defaultRiskTier: 'L2_WRITE',
    actions: [
      { action: 'list', summary: 'List sources', riskTier: 'L0_READ', undoable: false, fields: [] },
      {
        action: 'toggle',
        summary: 'Enable or disable a source',
        riskTier: 'L2_WRITE',
        undoable: true,
        fields: [
          { name: 'id', type: 'string', description: 'Source ID' },
          { name: 'name', type: 'string', description: 'Source name' },
          { name: 'enabled', type: 'boolean', description: 'Target enabled state' },
        ],
      },
      {
        action: 'add_rss',
        summary: 'Add an HTTPS RSS/Atom source',
        riskTier: 'L2_WRITE',
        undoable: true,
        fields: [
          { name: 'name', type: 'string', description: 'Optional display name (defaults to host)' },
          { name: 'url', type: 'string', required: true, description: 'HTTPS feed URL' },
          { name: 'authorityScore', type: 'number', min: 1, max: 10, description: 'Authority 1-10' },
        ],
      },
      {
        action: 'remove',
        summary: 'Remove a custom source',
        riskTier: 'L3_HIGH_RISK',
        undoable: true,
        fields: [
          { name: 'id', type: 'string', description: 'Source ID' },
          { name: 'name', type: 'string', description: 'Source name' },
        ],
      },
      {
        action: 'fetch_now',
        summary: 'Fetch live items from enabled sources',
        riskTier: 'L3_HIGH_RISK',
        undoable: false,
        fields: [
          { name: 'id', type: 'string', description: 'Optional single source ID' },
        ],
      },
    ],
  },
  {
    name: 'manage_topics',
    domain: 'studio',
    summary: 'Manage interest boost topics, mute rules, and topic lens focus.',
    defaultRiskTier: 'L2_WRITE',
    actions: [
      { action: 'list', summary: 'List topics & mutes', riskTier: 'L0_READ', undoable: false, fields: [] },
      {
        action: 'upsert_boost',
        summary: 'Add or update a boost topic',
        riskTier: 'L2_WRITE',
        undoable: true,
        fields: [
          { name: 'label', type: 'string', required: true, description: 'Topic label' },
          { name: 'keywords', type: 'string_array', description: 'Matching keywords' },
          { name: 'weight', type: 'number', min: 0.5, max: 5, description: 'Weight 0.5-5.0' },
        ],
      },
      {
        action: 'add_mute',
        summary: 'Add a mute/demote rule',
        riskTier: 'L2_WRITE',
        undoable: true,
        fields: [
          { name: 'label', type: 'string', required: true, description: 'Mute rule label' },
          { name: 'keywords', type: 'string_array', description: 'Muted keywords' },
          { name: 'muteBehavior', type: 'enum', enumValues: ['hide', 'demote'], description: 'hide or demote' },
        ],
      },
      {
        action: 'focus_topic',
        summary: 'Focus feed on a topic lens',
        riskTier: 'L1_UI',
        undoable: false,
        fields: [
          { name: 'id', type: 'string', description: 'Topic ID' },
          { name: 'label', type: 'string', description: 'Topic label' },
        ],
      },
      {
        action: 'remove',
        summary: 'Remove a topic or mute rule',
        riskTier: 'L3_HIGH_RISK',
        undoable: true,
        fields: [
          { name: 'id', type: 'string', description: 'Topic ID' },
          { name: 'label', type: 'string', description: 'Topic label' },
        ],
      },
    ],
  },
  {
    name: 'manage_notes',
    domain: 'studio',
    summary: 'Search or write structured notes with #tags and [[paperId]] backlinks.',
    defaultRiskTier: 'L2_WRITE',
    actions: [
      {
        action: 'list',
        summary: 'List structured notes',
        riskTier: 'L0_READ',
        undoable: false,
        fields: [
          { name: 'query', type: 'string', description: 'Optional search query' },
          { name: 'tag', type: 'string', description: 'Optional #tag filter' },
        ],
      },
      {
        action: 'search',
        summary: 'Search structured notes',
        riskTier: 'L0_READ',
        undoable: false,
        fields: [
          { name: 'query', type: 'string', description: 'Search query' },
          { name: 'tag', type: 'string', description: 'Filter by #tag' },
        ],
      },
      {
        action: 'summarize_topic_notes',
        summary: 'Summarize notes for a topic',
        riskTier: 'L0_READ',
        undoable: false,
        fields: [{ name: 'topic', type: 'string', description: 'Topic name or tag' }],
      },
      {
        action: 'add_topic_note',
        summary: 'Create a standalone topic note',
        riskTier: 'L2_WRITE',
        undoable: true,
        fields: [
          { name: 'title', type: 'string', description: 'Optional note title' },
          { name: 'content', type: 'string', required: true, description: 'Markdown body' },
        ],
      },
      {
        action: 'add_paper_note',
        summary: 'Add or update a paper note',
        riskTier: 'L2_WRITE',
        undoable: true,
        fields: [
          { name: 'paperId', type: 'string', required: true, description: 'Paper ID' },
          { name: 'content', type: 'string', required: true, description: 'Markdown body' },
        ],
      },
      {
        action: 'remove',
        summary: 'Delete a structured note',
        riskTier: 'L3_HIGH_RISK',
        undoable: true,
        fields: [{ name: 'id', type: 'string', required: true, description: 'Note ID' }],
      },
    ],
  },
  {
    name: 'manage_reading',
    domain: 'studio',
    summary: 'Inspect 30-day reading telemetry, update reading queue, or generate Weekly Digest.',
    defaultRiskTier: 'L2_WRITE',
    actions: [
      { action: 'stats', summary: 'Get 30-day reading stats', riskTier: 'L0_READ', undoable: false, fields: [] },
      { action: 'list', summary: 'List reading stats and backlog queue', riskTier: 'L0_READ', undoable: false, fields: [] },
      { action: 'weekly_digest', summary: 'Generate Weekly Digest Markdown', riskTier: 'L0_READ', undoable: false, fields: [] },
      {
        action: 'set_status',
        summary: 'Update paper reading queue status',
        riskTier: 'L2_WRITE',
        undoable: true,
        fields: [
          { name: 'paperId', type: 'string', required: true, description: 'Paper ID' },
          { name: 'status', type: 'enum', required: true, enumValues: ['inbox', 'later', 'reading', 'done', 'archived'], description: 'Target status' },
        ],
      },
      {
        action: 'remove',
        summary: 'Remove paper from reading queue',
        riskTier: 'L3_HIGH_RISK',
        undoable: true,
        fields: [{ name: 'paperId', type: 'string', required: true, description: 'Paper ID' }],
      },
    ],
  },
  // --- v3.3 Milestone 1 + 2: Full-app aligned capabilities ---
  {
    name: 'manage_workspaces',
    domain: 'workspace',
    summary: 'List, switch, or create isolated discipline workspaces (ai-cs, medicine, github-radar).',
    defaultRiskTier: 'L1_UI',
    actions: [
      { action: 'list', summary: 'List all workspaces', riskTier: 'L0_READ', undoable: false, fields: [] },
      {
        action: 'switch',
        summary: 'Switch active workspace',
        riskTier: 'L1_UI',
        undoable: false,
        fields: [{ name: 'workspaceId', type: 'string', required: true, description: 'Target workspace ID' }],
      },
      {
        action: 'create',
        summary: 'Create a new isolated workspace',
        riskTier: 'L2_WRITE',
        undoable: false,
        fields: [
          { name: 'name', type: 'string', required: true, description: 'Workspace name' },
          { name: 'discipline', type: 'enum', required: true, enumValues: ['ai-cs', 'medicine', 'github-radar'], description: 'Discipline pack' },
        ],
      },
    ],
  },
  {
    name: 'manage_catalog',
    domain: 'studio',
    summary: 'Search or subscribe curated CNS / CAS Q1-Q2 journals and GitHub Radar feeds.',
    defaultRiskTier: 'L0_READ',
    actions: [
      {
        action: 'search',
        summary: 'Search curated journal/radar catalog',
        riskTier: 'L0_READ',
        undoable: false,
        fields: [
          { name: 'discipline', type: 'enum', enumValues: ['ai-cs', 'medicine', 'github-radar'], description: 'Discipline filter' },
          { name: 'tier', type: 'enum', enumValues: ['CNS', 'Q1', 'Q2', 'TOP_LAB'], description: 'Tier filter' },
          { name: 'query', type: 'string', description: 'Keyword filter' },
        ],
      },
      {
        action: 'subscribe_tier',
        summary: 'Batch subscribe a curated tier bundle',
        riskTier: 'L2_WRITE',
        undoable: true,
        fields: [
          { name: 'discipline', type: 'enum', enumValues: ['ai-cs', 'medicine', 'github-radar'], description: 'Target discipline' },
          { name: 'tier', type: 'enum', required: true, enumValues: ['CNS', 'Q1', 'Q2', 'TOP_LAB'], description: 'Tier bundle to subscribe' },
        ],
      },
    ],
  },
  {
    name: 'manage_preferences',
    domain: 'settings',
    summary: 'Read or update non-secret UI/reader preferences (theme, fontSize, bilingualMode, rankingPreset). Never accesses API keys/tokens.',
    defaultRiskTier: 'L1_UI',
    actions: [
      { action: 'get', summary: 'Get non-secret preferences', riskTier: 'L0_READ', undoable: false, fields: [] },
      {
        action: 'update',
        summary: 'Update non-secret UI/reader preferences',
        riskTier: 'L1_UI',
        undoable: false,
        fields: [
          { name: 'theme', type: 'enum', enumValues: ['tactical', 'light', 'sepia', 'oled'], description: 'App theme' },
          { name: 'fontSize', type: 'enum', enumValues: ['S', 'M', 'L'], description: 'Reader font size' },
          { name: 'ttsRate', type: 'number', min: 0.5, max: 2, description: 'TTS playback rate (0.5-2.0)' },
          { name: 'bilingualMode', type: 'enum', enumValues: ['original', 'bilingual', 'zh'], description: 'Bilingual display mode' },
          { name: 'translateFeedTitles', type: 'boolean', description: 'Auto-translate feed titles' },
          { name: 'rankingPreset', type: 'enum', enumValues: ['balanced', 'resonance', 'academic', 'opensource'], description: 'Ranking preset' },
        ],
      },
    ],
  },
  {
    name: 'manage_lab',
    domain: 'lab',
    summary: 'Create, preview, toggle, pin, rollback, run, or remove declarative Experimental Lab extensions (filter_rank_rule, view_widget, source_recipe, workflow_macro).',
    defaultRiskTier: 'L3_HIGH_RISK',
    actions: [
      {
        action: 'list',
        summary: 'List workspace lab extensions',
        riskTier: 'L0_READ',
        undoable: false,
        fields: [
          { name: 'kind', type: 'enum', enumValues: ['filter_rank_rule', 'view_widget', 'source_recipe', 'workflow_macro'], description: 'Optional extension kind filter' },
        ],
      },
      {
        action: 'preview',
        summary: 'Dry-run preview a filter_rank_rule or view_widget without saving',
        riskTier: 'L0_READ',
        undoable: false,
        fields: [
          { name: 'payload', type: 'object', required: true, description: 'Declarative extension payload' },
        ],
      },
      {
        action: 'upsert',
        summary: 'Create or update a declarative lab extension (requires L3 approval)',
        riskTier: 'L3_HIGH_RISK',
        undoable: true,
        fields: [
          { name: 'id', type: 'string', description: 'Existing extension ID to update' },
          { name: 'name', type: 'string', required: true, description: 'Human-readable name' },
          { name: 'description', type: 'string', description: 'Short description' },
          { name: 'enabled', type: 'boolean', description: 'Whether enabled immediately' },
          { name: 'pinnedTo', type: 'enum', enumValues: ['none', 'feed_top', 'studio_lab'], description: 'UI mount slot' },
          { name: 'payload', type: 'object', required: true, description: 'Declarative payload matching kind' },
        ],
      },
      {
        action: 'toggle',
        summary: 'Enable or disable a lab extension',
        riskTier: 'L2_WRITE',
        undoable: true,
        fields: [
          { name: 'id', type: 'string', required: true, description: 'Extension ID' },
          { name: 'enabled', type: 'boolean', required: true, description: 'Target state' },
        ],
      },
      {
        action: 'pin',
        summary: 'Pin or unpin a view_widget to feed_top or studio_lab',
        riskTier: 'L1_UI',
        undoable: true,
        fields: [
          { name: 'id', type: 'string', required: true, description: 'Extension ID' },
          { name: 'pinnedTo', type: 'enum', required: true, enumValues: ['none', 'feed_top', 'studio_lab'], description: 'Target mount slot' },
        ],
      },
      {
        action: 'rollback',
        summary: 'Rollback a lab extension to a previous version snapshot',
        riskTier: 'L2_WRITE',
        undoable: true,
        fields: [
          { name: 'id', type: 'string', required: true, description: 'Extension ID' },
          { name: 'targetVersion', type: 'number', min: 1, max: 999, description: 'Optional version number' },
        ],
      },
      {
        action: 'run_workflow',
        summary: 'Execute a saved workflow_macro or source_recipe extension',
        riskTier: 'L3_HIGH_RISK',
        undoable: false,
        fields: [
          { name: 'id', type: 'string', required: true, description: 'Extension ID' },
        ],
      },
      {
        action: 'remove',
        summary: 'Remove a lab extension',
        riskTier: 'L3_HIGH_RISK',
        undoable: true,
        fields: [
          { name: 'id', type: 'string', required: true, description: 'Extension ID' },
        ],
      },
    ],
  },
] as const;

const REGISTRY_BY_NAME: ReadonlyMap<string, CapabilitySpec> = new Map(
  CAPABILITY_REGISTRY.map((spec) => [spec.name, spec]),
);

export const ALL_CAPABILITY_NAMES: readonly string[] = CAPABILITY_REGISTRY.map((c) => c.name);

export function getCapabilitySpec(name: string): CapabilitySpec | undefined {
  return REGISTRY_BY_NAME.get(name);
}

export function extractNormalizedAction(args?: Record<string, unknown>): string {
  const raw = args && typeof args.action === 'string' ? args.action.trim().toLowerCase() : '';
  return raw || 'execute';
}

function findActionSpec(spec: CapabilitySpec, action: string): CapabilityActionSpec | undefined {
  return spec.actions.find((a) => a.action === action);
}

/**
 * Single source of truth for risk tier resolution.
 * Unknown tools or unknown actions on multi-action tools fail closed into L3_HIGH_RISK.
 */
export function resolveCapabilityRiskTier(
  tool: string,
  args?: Record<string, unknown>,
): PermissionRiskTier {
  const spec = REGISTRY_BY_NAME.get(tool);
  if (!spec) return 'L3_HIGH_RISK';
  const hasExplicitAction = Boolean(args && typeof args.action === 'string' && args.action.trim());
  const action = extractNormalizedAction(args);
  const exact = findActionSpec(spec, action);
  if (exact) return exact.riskTier;
  // Single-action tools ('execute') accept omitted action
  if (spec.actions.length === 1 && spec.actions[0]?.action === 'execute') {
    return spec.actions[0].riskTier;
  }
  // Multi-action tools queried without an explicit action (e.g. resolveToolRiskTier('control_ui'))
  // return their uniform risk tier if all actions share the exact same tier; otherwise fail closed.
  if (!hasExplicitAction && spec.actions.length > 0) {
    const firstTier = spec.actions[0]!.riskTier;
    if (spec.actions.every((a) => a.riskTier === firstTier)) {
      return firstTier;
    }
  }
  return 'L3_HIGH_RISK';
}

export interface CapabilityValidationResult {
  ok: boolean;
  error?: string;
  normalizedArgs?: Record<string, unknown>;
}

const RANKING_PRESET_ALIASES: Record<string, string> = {
  frontier: 'academic',
  engineering: 'opensource',
  discussion: 'resonance',
  hot: 'resonance',
  popular: 'resonance',
};

const BILINGUAL_MODE_ALIASES: Record<string, string> = {
  zh_only: 'zh',
  chinese: 'zh',
  cn: 'zh',
  en: 'original',
  english: 'original',
};

/**
 * Coerce common LLM argument formatting quirks (numeric/boolean strings, single string for string_array,
 * documented field synonyms) BEFORE strict schema validation, while NEVER bypassing security guards.
 */
export function normalizeCapabilityArgs(
  tool: string,
  rawArgs: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(rawArgs)) {
    out[k] = v;
  }

  // Normalize common synonyms across tools
  if (tool === 'read_item_anatomy' && out.paperId === undefined && typeof out.id === 'string') {
    out.paperId = out.id;
  }
  if (tool === 'import_arxiv_paper' && out.arxivId === undefined) {
    const alias = out.id ?? out.paperId ?? out.url;
    if (typeof alias === 'string' || typeof alias === 'number') out.arxivId = String(alias);
  }
  if (tool === 'verify_pubmed' && out.query === undefined) {
    const alias = out.identifier ?? out.pmid ?? out.doi ?? out.pmcid;
    if (typeof alias === 'string' || typeof alias === 'number') out.query = String(alias);
  }
  if (tool === 'import_pmid_or_doi' && out.identifier === undefined) {
    const alias = out.pmid ?? out.pmcid ?? out.doi ?? out.query ?? out.id;
    if (typeof alias === 'string' || typeof alias === 'number') out.identifier = String(alias);
  }
  if (tool === 'save_research_note') {
    if (out.paperId === undefined && typeof out.id === 'string') out.paperId = out.id;
    if (out.appendText === undefined) {
      const alias = out.content ?? out.note ?? out.text;
      if (typeof alias === 'string') out.appendText = alias;
    }
  }
  if (tool === 'manage_workspaces' && out.workspaceId === undefined && typeof out.id === 'string') {
    out.workspaceId = out.id;
  }
  if (tool === 'manage_reading' && out.paperId === undefined && typeof out.id === 'string') {
    out.paperId = out.id;
  }
  if (tool === 'manage_notes') {
    if (out.content === undefined && typeof out.bodyMarkdown === 'string') {
      out.content = out.bodyMarkdown;
    }
    if (out.content === undefined && typeof out.body === 'string') {
      out.content = out.body;
    }
    if (out.id === undefined && typeof out.noteId === 'string') {
      out.id = out.noteId;
    }
    if (out.quote === undefined && typeof out.text === 'string') {
      out.quote = out.text;
    }
  }
  if (tool === 'manage_topics') {
    if (out.muteBehavior === undefined && typeof out.behavior === 'string') {
      out.muteBehavior = out.behavior;
    }
    if (out.label === undefined && typeof out.topic === 'string') {
      out.label = out.topic;
    }
    if (out.label === undefined && typeof out.keyword === 'string') {
      out.label = out.keyword;
    }
  }
  if (tool === 'manage_sources') {
    if (out.name === undefined && typeof out.query === 'string') {
      out.name = out.query;
    }
  }
  if (tool === 'fetch_web_images') {
    if (out.action === undefined) {
      out.action = typeof out.url === 'string' && out.url.trim() ? 'extract_from_url' : 'search_open_media';
    }
    if (out.url === undefined && typeof out.targetUrl === 'string') {
      out.url = out.targetUrl;
    }
  }
  if (tool === 'control_ui' && out.action === undefined) {
    if (typeof out.path === 'string') out.action = 'navigate';
    else if (typeof out.paperId === 'string' && !out.theme && !out.bilingualMode) out.action = 'open_paper';
    else if (out.theme || out.fontSize || out.bilingualMode) out.action = 'reader_control';
    else out.action = 'feed_control';
  }
  if (typeof out.action === 'string') {
    out.action = out.action.trim().toLowerCase();
  }

  // Coerce rankingPreset & bilingualMode aliases
  if (typeof out.rankingPreset === 'string') {
    const lower = out.rankingPreset.trim().toLowerCase();
    out.rankingPreset = RANKING_PRESET_ALIASES[lower] ?? lower;
  }
  if (typeof out.bilingualMode === 'string') {
    const lower = out.bilingualMode.trim().toLowerCase();
    out.bilingualMode = BILINGUAL_MODE_ALIASES[lower] ?? lower;
  }

  const spec = REGISTRY_BY_NAME.get(tool);
  if (!spec) return out;
  const actionName = extractNormalizedAction(out);
  const actionSpec =
    findActionSpec(spec, actionName) ??
    (spec.actions.length === 1 && spec.actions[0]?.action === 'execute' ? spec.actions[0] : undefined);
  if (!actionSpec) return out;

  for (const field of actionSpec.fields) {
    const val = out[field.name];
    if (val === undefined || val === null) continue;
    if (field.type === 'string' && typeof val === 'number' && Number.isFinite(val)) {
      out[field.name] = String(val);
    } else if (field.type === 'number' && typeof val === 'string' && val.trim() !== '') {
      const n = Number(val);
      if (Number.isFinite(n)) out[field.name] = n;
    } else if (field.type === 'boolean' && typeof val === 'string') {
      const lower = val.trim().toLowerCase();
      if (lower === 'true') out[field.name] = true;
      else if (lower === 'false') out[field.name] = false;
    } else if (field.type === 'string_array' && typeof val === 'string') {
      const parts = val
        .split(/[,，\n]/)
        .map((s) => s.trim())
        .filter(Boolean);
      out[field.name] = parts;
    } else if (field.type === 'object' && typeof val === 'string' && val.trim().startsWith('{')) {
      try {
        const parsedObj = JSON.parse(val);
        if (parsedObj && typeof parsedObj === 'object' && !Array.isArray(parsedObj)) {
          out[field.name] = parsedObj;
        }
      } catch {
        // leave original string so validator reports clear error
      }
    } else if (field.type === 'enum' && typeof val === 'string') {
      const trimmed = val.trim();
      const matched = field.enumValues?.find((e) => e.toLowerCase() === trimmed.toLowerCase());
      if (matched) out[field.name] = matched;
    }
  }

  return out;
}

function validateField(field: CapabilityFieldSpec, value: unknown): string | null {
  if (value === undefined || value === null || value === '') {
    return field.required ? `缺少必填参数 ${field.name}` : null;
  }
  switch (field.type) {
    case 'string':
      if (typeof value !== 'string') return `参数 ${field.name} 必须为字符串`;
      return null;
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        return `参数 ${field.name} 必须为有限数字`;
      }
      if (field.min !== undefined && value < field.min) {
        return `参数 ${field.name} 不能小于 ${field.min}`;
      }
      if (field.max !== undefined && value > field.max) {
        return `参数 ${field.name} 不能大于 ${field.max}`;
      }
      return null;
    case 'boolean':
      if (typeof value !== 'boolean') return `参数 ${field.name} 必须为布尔值`;
      return null;
    case 'string_array':
      if (!Array.isArray(value) || value.some((v) => typeof v !== 'string')) {
        return `参数 ${field.name} 必须为字符串数组`;
      }
      return null;
    case 'object':
      if (typeof value !== 'object' || Array.isArray(value)) {
        return `参数 ${field.name} 必须为对象`;
      }
      return null;
    case 'enum':
      if (typeof value !== 'string' || !field.enumValues?.includes(value)) {
        return `参数 ${field.name} 必须为 ${field.enumValues?.join('|') ?? '合法枚举值'} 之一`;
      }
      return null;
  }
}

export function validateCapabilityArgs(
  tool: string,
  rawArgs: Record<string, unknown>,
): CapabilityValidationResult {
  const spec = REGISTRY_BY_NAME.get(tool);
  if (!spec) {
    return { ok: false, error: `未知能力：${tool}` };
  }

  for (const key of Object.keys(rawArgs)) {
    if (FORBIDDEN_PROTO_KEYS.has(key)) {
      return { ok: false, error: `非法参数键：${key}` };
    }
    if (tool === 'manage_preferences' && SECRET_KEY_RE.test(key)) {
      return { ok: false, error: `安全红线：manage_preferences 禁止读写凭据字段「${key}」` };
    }
  }

  const args = normalizeCapabilityArgs(tool, rawArgs);
  const actionName = extractNormalizedAction(args);
  let actionSpec = findActionSpec(spec, actionName);
  if (!actionSpec && spec.actions.length === 1 && spec.actions[0]?.action === 'execute') {
    actionSpec = spec.actions[0];
  }
  if (!actionSpec) {
    const validActions = spec.actions.map((a) => a.action).join('|');
    return { ok: false, error: `${tool} 不支持动作「${actionName}」，可选：${validActions}` };
  }

  for (const field of actionSpec.fields) {
    const err = validateField(field, args[field.name]);
    if (err) return { ok: false, error: err };
  }

  return { ok: true, normalizedArgs: args };
}

function formatFieldSignature(fields: readonly CapabilityFieldSpec[]): string {
  if (fields.length === 0) return '';
  return fields
    .map((f) => {
      const typeStr = f.enumValues ? f.enumValues.map((v) => `"${v}"`).join('|') : f.type;
      return `"${f.name}"${f.required ? '' : '?'}: ${typeStr}`;
    })
    .join(', ');
}

/**
 * Generates compact, schema-aligned ReAct tool docs with explicit per-action field signatures
 * so LLMs never have to guess multi-action parameter names.
 */
export function renderPermittedToolDocs(permittedTools: ReadonlySet<string>): string[] {
  const lines: string[] = [];
  let idx = 1;
  for (const spec of CAPABILITY_REGISTRY) {
    if (!permittedTools.has(spec.name)) continue;
    const isMulti = !(spec.actions.length === 1 && spec.actions[0]?.action === 'execute');
    if (isMulti) {
      const actionSigs = spec.actions.map((a) => {
        const fSig = formatFieldSignature(a.fields);
        return fSig ? `${a.action}(${fSig})` : `${a.action}()`;
      });
      lines.push(
        `${idx}. ${spec.name} [actions: ${actionSigs.join(' | ')}] — ${spec.summary}`,
      );
    } else {
      const fSig = formatFieldSignature(spec.actions[0]?.fields ?? []);
      lines.push(`${idx}. ${spec.name}: { ${fSig} } — ${spec.summary}`);
    }
    idx += 1;
  }
  return lines;
}
