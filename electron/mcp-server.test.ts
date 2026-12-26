// @vitest-environment node
import fs from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { crc32 } from 'node:zlib';
import { PassThrough, Readable, Writable } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_PREFERENCE_SETTINGS } from '../src/shared/preferences.js';
import { formatPromptTimestamp } from './prompt-bundle-store.js';
import type { ProjectData } from '../src/shared/types.js';
import { emptyProject } from '../src/shared/utils.js';
import {
  BUNDLE_NOT_PREPARED,
  createMcpTools,
  handleMcpJsonRpc,
  LocalMcpServer,
  omitSecretFields,
} from './mcp-server.js';

const fixtures: string[] = [];
const servers: LocalMcpServer[] = [];

describe('local MCP preference lifecycle', () => {
  it('does not persist opt-in when the loopback port is already occupied', async () => {
    const occupied = new LocalMcpServer({
      enabled: () => true,
      workspacePath: () => null,
      appVersion: () => 'test',
    });
    const candidate = new LocalMcpServer({
      enabled: () => false,
      workspacePath: () => null,
      appVersion: () => 'test',
    });
    servers.push(occupied, candidate);
    const address = await occupied.sync({ port: 0 });
    const persist = vi.fn(async () => {});
    await expect(candidate.savePreference(true, persist, { port: address!.port })).rejects.toThrow(
      'Your setting was not changed',
    );
    expect(persist).not.toHaveBeenCalled();
    expect(candidate.listening()).toBeNull();
    expect(occupied.listening()).toEqual(address);
  });

  it('closes a staged listener after a failed save and can retry successfully', async () => {
    let enabled = false;
    const server = new LocalMcpServer({
      enabled: () => enabled,
      workspacePath: () => null,
      appVersion: () => 'test',
    });
    servers.push(server);
    await expect(
      server.savePreference(
        true,
        async () => {
          throw new Error('disk full');
        },
        { port: 0 },
      ),
    ).rejects.toThrow('disk full');
    expect(server.listening()).toBeNull();
    expect(enabled).toBe(false);
    await server.savePreference(
      true,
      async () => {
        enabled = true;
      },
      { port: 0 },
    );
    expect(server.listening()?.host).toBe('127.0.0.1');
    await server.savePreference(false, async () => {
      enabled = false;
    });
    expect(server.listening()).toBeNull();
  });
});
afterEach(async () => {
  vi.restoreAllMocks();
  for (const server of servers.splice(0)) await server.stop();
  for (const fixture of fixtures.splice(0)) await fs.rm(fixture, { recursive: true, force: true });
});

const PAIRING_SECRET = 'pairing-secret-token-AAAAAAAAAAAAA';
const MANAGEMENT_SECRET = 'management-secret-token-BBBBBBBBBBB';
const TIMESTAMP = '2026-09-13T00:00:00.000Z';

async function workspace() {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'imnota-mcp-')));
  fixtures.push(root);
  return root;
}

function projectData(id = 'review-project'): ProjectData {
  const project = emptyProject('Review', 'Review description', 'Workspace');
  project.schemaVersion = 4;
  project.id = id;
  project.createdAt = TIMESTAMP;
  project.updatedAt = TIMESTAMP;
  project.contentItems = [
    {
      id: 'text-1',
      kind: 'text',
      collectionId: '001-collection',
      position: 1,
      includeInExport: true,
      createdAt: TIMESTAMP,
      updatedAt: TIMESTAMP,
      markdownFilename: 'notes.md',
      preview: 'Notes preview',
    },
  ];
  project.screenshots = [
    {
      collectionId: '001-collection',
      id: 'shot-1',
      originalFilename: 'login.png',
      storedFilename: 'login.png',
      title: 'Login screen',
      description: 'Login description',
      position: 0,
      createdAt: TIMESTAMP,
      updatedAt: TIMESTAMP,
      priority: 'high',
      annotationFile: 'collections/001-collection/annotations/login.png.json',
      descriptionFile: 'collections/001-collection/descriptions/login.png.md',
      originalWidth: 100,
      originalHeight: 80,
      includeInExport: true,
    },
  ];
  return project;
}

async function writeProject(root: string, project: ProjectData) {
  const projectPath = path.join(root, project.id);
  const collection = path.join(projectPath, 'collections', '001-collection');
  await fs.mkdir(path.join(collection, 'screenshots'), { recursive: true });
  await fs.mkdir(path.join(collection, 'descriptions'), { recursive: true });
  await fs.mkdir(path.join(collection, 'text'), { recursive: true });
  await fs.mkdir(path.join(collection, 'exports'), { recursive: true });
  await fs.writeFile(path.join(projectPath, 'project.json'), JSON.stringify(project));
  await fs.writeFile(path.join(collection, 'screenshots', 'login.png'), 'png-bytes');
  await fs.writeFile(path.join(collection, 'descriptions', 'login.png.md'), 'Login description');
  await fs.writeFile(path.join(collection, 'text', 'notes.md'), 'Full notes markdown');
  await fs.writeFile(
    path.join(projectPath, '.imnota-recovery.json'),
    JSON.stringify({ pairingToken: PAIRING_SECRET, project }),
  );
  return projectPath;
}

async function writeSecrets(root: string, projectPath: string) {
  const backups = path.join(root, '.imnota-backups', 'snap', 'data');
  await fs.mkdir(backups, { recursive: true });
  await fs.writeFile(path.join(backups, 'secret.txt'), MANAGEMENT_SECRET);
  await fs.writeFile(
    path.join(root, 'hosted-shares.json'),
    JSON.stringify([{ pairingToken: PAIRING_SECRET, managementToken: MANAGEMENT_SECRET }]),
  );
  await fs.mkdir(path.join(projectPath, '.imnota-transactions'), { recursive: true });
  await fs.writeFile(
    path.join(projectPath, '.imnota-transactions', 'journal.json'),
    JSON.stringify({ pairingToken: PAIRING_SECRET }),
  );
}

function toolsFor(workspacePath: string, enabled = true) {
  return createMcpTools({
    enabled: () => enabled,
    workspacePath: () => workspacePath,
    appVersion: () => '0.2.7',
  });
}

async function callTool(workspacePath: string, name: string, args: Record<string, unknown> = {}) {
  const tool = toolsFor(workspacePath).find((candidate) => candidate.name === name);
  if (!tool) throw new Error(`Missing tool ${name}`);
  return tool.handle(args);
}

describe('local MCP server lifecycle', () => {
  it('does not start a listener while local agent access is off', async () => {
    const server = new LocalMcpServer({
      enabled: () => false,
      workspacePath: () => null,
      appVersion: () => '0.2.7',
    });
    servers.push(server);
    expect(await server.sync({ port: 0 })).toBeNull();
    expect(server.listening()).toBeNull();
    expect(
      await server.startStdio(Readable.from([]), new Writable({ write: (_c, _e, done) => done() })),
    ).toBe(false);
  });

  it('listens only on 127.0.0.1 when enabled', async () => {
    const server = new LocalMcpServer({
      enabled: () => true,
      workspacePath: () => null,
      appVersion: () => '0.2.7',
    });
    servers.push(server);
    const address = await server.sync({ port: 0 });
    expect(address).toMatchObject({ host: '127.0.0.1' });
    expect(address?.port).toBeGreaterThan(0);
    const listed = await fetch(`http://127.0.0.1:${address!.port}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(listed.ok).toBe(true);
    expect(listed.headers.get('access-control-allow-origin')).toBeNull();
    const body = (await listed.json()) as { result: { tools: Array<{ name: string }> } };
    expect(body.result.tools.map((tool) => tool.name)).toEqual([
      'list_projects',
      'list_collections',
      'list_collection_items',
      'get_latest_bundle',
      'list_new_since',
      'get_bundle',
      'inspect_bundle',
      'get_item',
      'search_saved_text',
    ]);
    const fromBrowser = await fetch(`http://127.0.0.1:${address!.port}/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    });
    expect(fromBrowser.status).toBe(403);
  });
});

describe('local MCP tools', () => {
  it('discovers archived projects only when requested and preserves default active discovery', async () => {
    const root = await workspace();
    const active = await writeProject(root, projectData('active-project'));
    const archivedData = projectData('archived-project');
    archivedData.status = 'archived';
    const archived = await writeProject(root, archivedData);
    const before = await savedFiles(root);
    const paths = (result: unknown) =>
      (result as { projects: Array<{ path: string }> }).projects.map((project) => project.path);
    expect(paths(await callTool(root, 'list_projects'))).toEqual([active]);
    expect(paths(await callTool(root, 'list_projects', { scope: 'archived' }))).toEqual([archived]);
    const archiveCollections = (await callTool(root, 'list_collections', {
      projectPath: archived,
    })) as CollectionResult;
    const archiveItems = (await callTool(root, 'list_collection_items', {
      projectPath: archived,
      collectionId: archiveCollections.collections[0]!.id,
    })) as { items: Array<{ id: string; next: { tool: string; arguments: Record<string, unknown> } }> };
    const readAction = archiveItems.items.find((item) => item.id === 'text-1')!.next;
    const archivedRead = await protocolCall(toolsFor(root), readAction.tool, readAction.arguments);
    expect(JSON.parse(archivedRead.result!.content[0]!.text!).markdown).toBe('Full notes markdown');
    expect(new Set(paths(await callTool(root, 'list_projects', { scope: 'all' })))).toEqual(
      new Set([active, archived]),
    );
    expect(
      (await protocolCall(toolsFor(root, false), 'list_projects', { scope: 'all' })).result?.isError,
    ).toBe(true);
    const directories = vi.spyOn(fs, 'opendir');
    expect((await protocolCall(toolsFor(root), 'list_projects', { scope: 'deleted' })).result?.isError).toBe(
      true,
    );
    expect(directories).not.toHaveBeenCalled();
    directories.mockRestore();
    expect(await savedFiles(root)).toEqual(before);
  });

  it('provides item read actions that remain subject to current workspace authorization', async () => {
    const root = await workspace();
    const projectPath = await writeProject(root, projectData());
    const result = (await callTool(root, 'list_collection_items', {
      projectPath,
      collectionId: '001-collection',
    })) as { items: Array<{ id: string; next: { tool: string; arguments: Record<string, unknown> } }> };
    const action = result.items.find((item) => item.id === 'text-1')!.next;
    expect(action).toEqual({ tool: 'get_item', arguments: { projectPath, itemId: 'text-1' } });
    const read = await protocolCall(toolsFor(root), action.tool, action.arguments);
    expect(JSON.parse(read.result!.content[0]!.text!).markdown).toBe('Full notes markdown');
    const other = await workspace();
    expect((await protocolCall(toolsFor(other), action.tool, action.arguments)).result?.isError).toBe(true);
  });

  it('rejects whitespace-only search before scanning while preserving valid queries', async () => {
    const root = await workspace();
    const search = vi.fn(async () => ({ results: [], warnings: [], totalMatches: 0 }));
    const tools = createMcpTools({
      enabled: () => true,
      workspacePath: () => root,
      appVersion: () => 'test',
      search,
    });
    for (const query of [' ', '\t\n', '\u2003']) {
      const result = await handleMcpJsonRpc(
        {
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'search_saved_text', arguments: { query } },
        },
        tools,
        'test',
      );
      expect(result).toMatchObject({
        result: { isError: true, content: [{ text: 'Invalid tool arguments: query.' }] },
      });
    }
    expect(search).not.toHaveBeenCalled();
    await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'search_saved_text', arguments: { query: ' queue ' } },
      },
      tools,
      'test',
    );
    expect(search).toHaveBeenCalledWith(expect.objectContaining({ query: ' queue ' }));
  });

  it('rejects path traversal and reserved backup folders', async () => {
    const root = await workspace();
    const projectPath = await writeProject(root, projectData());
    await writeSecrets(root, projectPath);
    await expect(
      callTool(root, 'list_collection_items', {
        projectPath: path.join(root, '..', 'outside'),
        collectionId: '001-collection',
      }),
    ).rejects.toThrow(/outside the selected workspace/);
    await expect(
      callTool(root, 'get_item', {
        projectPath: path.join(root, '.imnota-backups', 'snap', 'data'),
        itemId: 'shot-1',
      }),
    ).rejects.toThrow(/Backup and recovery folders/);
    await expect(
      callTool(root, 'get_latest_bundle', {
        projectPath: path.join(projectPath, '..', '..', os.tmpdir()),
        collectionId: '001-collection',
      }),
    ).rejects.toThrow(/outside the selected workspace/);
    await expect(
      callTool(root, 'list_collection_items', {
        projectPath,
        collectionId: '../exports',
      }),
    ).rejects.toThrow();
  });

  it('lists bundles newer than a time, newest first, without content or writes', async () => {
    const root = await workspace();
    const project = projectData();
    project.collections.push({ ...project.collections[0]!, id: '002-archived', name: 'Old', archived: true });
    const projectPath = await writeProject(root, project);
    await writeBundle(projectPath, 'Review - 260901-090000');
    await writeBundle(projectPath, 'Review - 260902-110000');
    await writeBundle(projectPath, 'Review - 260902-120000');
    await writeBundle(projectPath, 'Old - 260902-123000', '# Archived', TEST_PNG, '002-archived');
    const before = await savedFiles(root);
    const listed = (await callTool(root, 'list_new_since', { since: '2026-09-02T11:00:00' })) as {
      bundles: Array<{ id: string; setName: string; preparedAt: string; folderPath: string }>;
      more: boolean;
    };
    expect(listed.bundles.map((bundle) => bundle.setName)).toEqual(['Review - 260902-120000']);
    expect(listed.bundles[0]).toMatchObject({ preparedAt: '2026-09-02T12:00:00', projectPath });
    expect(listed.bundles[0]).not.toHaveProperty('markdown');
    expect(listed.more).toBe(false);
    // The id is the same one get_bundle accepts.
    const read = (await callTool(root, 'get_bundle', { id: listed.bundles[0]!.id })) as BundleResult;
    expect(read.setName).toBe('Review - 260902-120000');

    const recent = (await callTool(root, 'list_new_since', { projectPath, limit: 2 })) as typeof listed;
    expect(recent.bundles.map((bundle) => bundle.setName)).toEqual([
      'Review - 260902-120000',
      'Review - 260902-110000',
    ]);
    expect(recent.more).toBe(true);
    expect(await savedFiles(root)).toEqual(before);
  });

  it('excludes archived projects from broad and narrowed list_new_since queries without writes', async () => {
    const root = await workspace();
    const activePath = await writeProject(root, projectData('active-project'));
    const archived = projectData('archived-project');
    archived.status = 'archived';
    const archivedPath = await writeProject(root, archived);
    await writeBundle(activePath);
    await writeBundle(archivedPath);
    const before = await savedFiles(root);
    const listed = (await callTool(root, 'list_new_since', {})) as {
      bundles: Array<{ projectPath: string }>;
    };
    expect(listed.bundles.map((bundle) => bundle.projectPath)).toEqual([activePath]);
    expect(await callTool(root, 'list_new_since', { projectPath: archivedPath })).toEqual({
      bundles: [],
      more: false,
    });
    expect(await savedFiles(root)).toEqual(before);
  });

  it('pages through timestamp ties without losing exports or writing workspace files', async () => {
    const root = await workspace();
    const projectPath = await writeProject(root, projectData());
    for (const name of ['Alpha', 'Beta', 'Gamma']) await writeBundle(projectPath, `${name} - 260902-120000`);
    const before = await savedFiles(root);
    type Page = { bundles: Array<{ id: string; setName: string }>; more: boolean; nextCursor?: string };
    const query = { since: '2026-09-02T11:00:00', projectPath, limit: 1 };
    const first = (await callTool(root, 'list_new_since', query)) as Page;
    expect(first.more).toBe(true);
    expect(first.nextCursor).toBe(first.bundles[0]!.id);
    const second = (await callTool(root, 'list_new_since', { ...query, cursor: first.nextCursor })) as Page;
    const third = (await callTool(root, 'list_new_since', { ...query, cursor: second.nextCursor })) as Page;
    expect([...first.bundles, ...second.bundles, ...third.bundles].map((bundle) => bundle.setName)).toEqual([
      'Alpha - 260902-120000',
      'Beta - 260902-120000',
      'Gamma - 260902-120000',
    ]);
    expect(third.more).toBe(false);
    expect(third.nextCursor).toBeUndefined();
    await expect(
      callTool(root, 'list_new_since', { ...query, cursor: 'b_' + '0'.repeat(32) }),
    ).rejects.toThrow(/cursor.*restart/i);
    await expect(callTool(root, 'list_new_since', { since: '2026-02-30T12:00:00' })).rejects.toThrow();
    expect(await savedFiles(root)).toEqual(before);
  });

  it('keeps list_new_since inside the workspace and behind the access switch', async () => {
    const root = await workspace();
    const projectPath = await writeProject(root, projectData());
    await writeBundle(projectPath);
    await expect(
      callTool(root, 'list_new_since', { projectPath: path.join(root, '..', 'outside') }),
    ).rejects.toThrow(/outside the selected workspace/);
    await expect(
      callTool(root, 'list_new_since', { projectPath: 'C:\\Users\\someone\\Elsewhere' }),
    ).rejects.toThrow(/outside the selected workspace/);
    await expect(callTool(root, 'list_new_since', { since: '10/10/2026' })).rejects.toThrow();
    await expect(callTool(root, 'list_new_since', { limit: 51 })).rejects.toThrow();
    const off = toolsFor(root, false).find((tool) => tool.name === 'list_new_since')!;
    await expect(off.handle({})).rejects.toThrow('Local agent access is off.');
  });

  it('errors get_latest_bundle without creating an export', async () => {
    const root = await workspace();
    const project = projectData();
    const projectPath = await writeProject(root, project);
    const exportsDirectory = path.join(projectPath, 'collections', '001-collection', 'exports');
    const before = await fs.readdir(exportsDirectory, { recursive: true });
    await expect(
      callTool(root, 'get_latest_bundle', { projectPath, collectionId: '001-collection' }),
    ).rejects.toThrow(BUNDLE_NOT_PREPARED);
    expect(await fs.readdir(exportsDirectory, { recursive: true })).toEqual(before);
  });

  it('reads an existing export and keeps hosted-share secrets out of tool output', async () => {
    const root = await workspace();
    const project = projectData();
    const projectPath = await writeProject(root, project);
    await writeSecrets(root, projectPath);
    const setName = 'Review - 260907-184205';
    const exportFolder = path.join(projectPath, 'collections', '001-collection', 'exports', setName);
    await fs.mkdir(exportFolder, { recursive: true });
    await fs.writeFile(path.join(exportFolder, `${setName} - 01.md`), '# Prompt 1\nVisible handoff text');
    await fs.writeFile(path.join(exportFolder, `${setName} - 01.png`), 'export-png');
    const outputs: unknown[] = [];
    outputs.push(await callTool(root, 'list_projects'));
    outputs.push(
      await callTool(root, 'list_collection_items', { projectPath, collectionId: '001-collection' }),
    );
    outputs.push(await callTool(root, 'get_item', { projectPath, itemId: 'shot-1' }));
    outputs.push(await callTool(root, 'get_item', { projectPath, itemId: 'text-1' }));
    outputs.push(await callTool(root, 'search_saved_text', { query: 'Login' }));
    const bundle = (await callTool(root, 'get_latest_bundle', {
      projectPath,
      collectionId: '001-collection',
    })) as {
      setName: string;
      bundles: Array<{ markdown: string; markdownPath: string; pngPath?: string }>;
    };
    outputs.push(bundle);
    expect(bundle.setName).toBe(setName);
    expect(bundle.bundles[0]?.markdown).toContain('Visible handoff text');
    expect(bundle.bundles[0]?.pngPath).toContain(`${setName} - 01.png`);
    const serialized = JSON.stringify(outputs);
    expect(serialized).not.toContain(PAIRING_SECRET);
    expect(serialized).not.toContain(MANAGEMENT_SECRET);
    expect(serialized).not.toContain('pairingToken');
    expect(serialized).not.toContain('managementToken');
    expect(omitSecretFields({ pairingToken: PAIRING_SECRET, url: 'https://app.imnota.xyz/s/x' })).toEqual({
      url: 'https://app.imnota.xyz/s/x',
    });
  });

  it('returns MCP tool errors without leaking secrets over JSON-RPC', async () => {
    const root = await workspace();
    const projectPath = await writeProject(root, projectData());
    await writeSecrets(root, projectPath);
    const tools = toolsFor(root);
    const missing = await handleMcpJsonRpc(
      {
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: { name: 'get_latest_bundle', arguments: { projectPath, collectionId: '001-collection' } },
      },
      tools,
      '0.2.7',
    );
    expect(missing).toMatchObject({
      result: { isError: true, content: [{ type: 'text', text: BUNDLE_NOT_PREPARED }] },
    });
    expect(JSON.stringify(missing)).not.toContain(PAIRING_SECRET);
  });
});

const TEST_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);

async function writeBundle(
  projectPath: string,
  setName = 'Review - 260913-120000',
  markdown = '# Saved bundle',
  png: Buffer | null = TEST_PNG,
  collectionId = '001-collection',
) {
  const folder = path.join(projectPath, 'collections', collectionId, 'exports', setName);
  await fs.mkdir(folder, { recursive: true });
  await fs.writeFile(path.join(folder, `${setName} - 01.md`), markdown);
  if (png) await fs.writeFile(path.join(folder, `${setName} - 01.png`), png);
  return folder;
}

interface BundleResult {
  id: string;
  setName: string;
  collectionId: string;
  bundles: Array<{
    bundleNumber: number;
    markdown: string;
    image: string;
    markdownOmitted?: boolean;
    pngPath?: string;
  }>;
  imagesIncluded: number;
  imagesOmitted: number;
  imagesInvalid: number;
  markdownOmitted: number;
  notes: string[];
}
interface CollectionResult {
  collections: Array<{
    id: string;
    archived: boolean;
    itemCount: number;
    preparedBundles: Array<{ id: string; setName: string }>;
  }>;
}
interface RpcResponse {
  error?: { code: number; message: string };
  result?: {
    isError: boolean;
    content: Array<{ type: string; text?: string; data?: string; mimeType?: string }>;
  };
}

async function protocolCall(
  tools: ReturnType<typeof createMcpTools>,
  name: string,
  args: Record<string, unknown> = {},
): Promise<RpcResponse> {
  return (await handleMcpJsonRpc(
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
    tools,
    'test',
  )) as RpcResponse;
}

async function savedFiles(root: string) {
  const names = (await fs.readdir(root, { recursive: true })).sort();
  const files: Record<string, string> = {};
  for (const name of names) {
    const target = path.join(root, name);
    if ((await fs.lstat(target)).isFile()) files[name] = (await fs.readFile(target)).toString('base64');
  }
  return files;
}

describe('prepared MCP bundle discovery and read boundaries', () => {
  it('resolves project identity once when browsing many collections', async () => {
    const root = await workspace();
    const project = projectData();
    project.screenshots = [];
    project.contentItems = [];
    project.collections = Array.from({ length: 40 }, (_, index) => ({
      ...project.collections[0]!,
      id: `collection-${index}`,
      name: `Collection ${index}`,
    }));
    const projectPath = await writeProject(root, project);
    const canonical = vi.spyOn(fs, 'realpath');
    const response = (await callTool(root, 'list_collections', { projectPath })) as {
      collections: unknown[];
    };
    expect(response.collections).toHaveLength(40);
    expect(canonical.mock.calls.filter(([target]) => String(target) === root)).toHaveLength(1);
    expect(canonical.mock.calls.filter(([target]) => String(target) === projectPath)).toHaveLength(1);
    console.log(
      JSON.stringify({
        workload: '40-collection-discovery',
        canonicalPathCalls: canonical.mock.calls.length,
      }),
    );
  });

  it('measures full, selected and text-only reads on a six-part synthetic export', async () => {
    const root = await workspace();
    const projectPath = await writeProject(root, projectData());
    const marker = Buffer.from('tEXtfixture\0' + 'x'.repeat(65_536));
    const chunk = Buffer.alloc(marker.length + 8);
    chunk.writeUInt32BE(marker.length - 4, 0);
    marker.copy(chunk, 4);
    chunk.writeUInt32BE(crc32(marker), chunk.length - 4);
    const png = Buffer.concat([TEST_PNG.subarray(0, -12), chunk, TEST_PNG.subarray(-12)]);
    const folder = await writeBundle(projectPath, undefined, '# Part 1', png);
    for (let number = 2; number <= 6; number++) {
      const prefix = path.join(folder, `${path.basename(folder)} - ${String(number).padStart(2, '0')}`);
      await fs.writeFile(prefix + '.md', `# Part ${number}`);
      await fs.writeFile(prefix + '.png', png);
    }
    const listed = (await callTool(root, 'list_collections', { projectPath })) as CollectionResult;
    const id = listed.collections[0]!.preparedBundles[0]!.id;
    const tools = toolsFor(root);
    const metrics: Array<{ mode: string; imageBytes: number; pngOpens: number; milliseconds: number }> = [];
    // Rotate order to avoid assigning all first-call overhead to the full-read mode.
    const modes = [
      { mode: 'full', args: {}, images: 6 },
      { mode: 'selected', args: { bundleNumbers: [3] }, images: 1 },
      { mode: 'text-only', args: { includeImages: false }, images: 0 },
    ];
    for (let sample = 0; sample < 3; sample++)
      for (let offset = 0; offset < modes.length; offset++) {
        const mode = modes[(sample + offset) % modes.length]!;
        const opens = vi.spyOn(fs, 'open');
        const started = performance.now();
        const response = await protocolCall(tools, 'get_bundle', { id, ...mode.args });
        const milliseconds = performance.now() - started;
        expect(response.result?.isError).toBe(false);
        const imageBytes = response
          .result!.content.slice(1)
          .reduce((total, block) => total + Buffer.from(block.data!, 'base64').length, 0);
        const pngOpens = opens.mock.calls.filter(([target]) => String(target).endsWith('.png')).length;
        opens.mockRestore();
        expect(imageBytes).toBe(mode.images * png.length);
        expect(pngOpens).toBe(mode.images);
        metrics.push({ mode: mode.mode, imageBytes, pngOpens, milliseconds });
      }
    console.log(
      JSON.stringify({ workload: 'six-part-export-with-64KiB-synthetic-PNG-ancillary-data', metrics }),
    );
  });

  it('reports discovery totals and truncation without claiming filename timestamps are freshness', async () => {
    const root = await workspace();
    const projectPath = await writeProject(root, projectData());
    const empty = (await callTool(root, 'list_collections', { projectPath })) as {
      collections: Array<{ preparedBundlesTotal: number; preparedBundlesTruncated: boolean }>;
    };
    expect(empty.collections[0]).toMatchObject({ preparedBundlesTotal: 0, preparedBundlesTruncated: false });
    for (let minute = 0; minute < 11; minute++)
      await writeBundle(projectPath, `Review - 260913-12${String(minute).padStart(2, '0')}00`);
    const listed = (await callTool(root, 'list_collections', { projectPath })) as {
      collections: Array<{
        preparedBundles: Array<{ setName: string }>;
        preparedBundlesTotal: number;
        preparedBundlesTruncated: boolean;
      }>;
    };
    const collection = listed.collections[0]!;
    expect(collection).toMatchObject({ preparedBundlesTotal: 11, preparedBundlesTruncated: true });
    expect(collection.preparedBundles).toHaveLength(10);
    expect(collection.preparedBundles[0]).toMatchObject({
      setName: 'Review - 260913-121000',
      sourceKind: 'saved-export',
      preparedAtBasis: 'filename-local-time',
      freshness: 'unknown',
    });
    expect(collection.preparedBundles.at(-1)!.setName).toBe('Review - 260913-120100');
  });

  it.each(['get_bundle', 'get_latest_bundle'])(
    '%s reads text-only without opening PNG payloads',
    async (name) => {
      const root = await workspace();
      const projectPath = await writeProject(root, projectData());
      await writeBundle(projectPath, undefined, '# ünicode');
      const listed = (await callTool(root, 'list_collections', { projectPath })) as CollectionResult;
      const id = listed.collections[0]!.preparedBundles[0]!.id;
      const before = await savedFiles(root);
      const opens = vi.spyOn(fs, 'open');
      const reads = vi.spyOn(fs, 'readFile');
      const response = await protocolCall(toolsFor(root), name, {
        ...(name === 'get_bundle' ? { id } : { projectPath }),
        includeImages: false,
      });
      expect(response.result?.isError).toBe(false);
      expect(response.result?.content).toHaveLength(1);
      expect(JSON.parse(response.result!.content[0]!.text!)).toMatchObject({
        sourceKind: 'saved-export',
        freshness: 'unknown',
        preparedAtBasis: 'filename-local-time',
        imagesIncluded: 0,
        imagesOmitted: 0,
        bundles: [
          { markdown: '# ünicode', markdownBytes: Buffer.byteLength('# ünicode'), image: 'not-requested' },
        ],
      });
      for (const [file] of [...opens.mock.calls, ...reads.mock.calls])
        expect(String(file).endsWith('.png')).toBe(false);
      opens.mockRestore();
      reads.mockRestore();
      expect(await savedFiles(root)).toEqual(before);
    },
  );

  it.each(['get_bundle', 'get_latest_bundle'])(
    '%s reads selected parts in saved order with correct image block indices',
    async (name) => {
      const root = await workspace();
      const projectPath = await writeProject(root, projectData());
      const folder = await writeBundle(projectPath);
      const setName = path.basename(folder);
      // A valid ancillary chunk makes part 3's bytes distinct, so swapped payloads fail.
      const marker = Buffer.from('tEXtfixture\0part-three');
      const chunk = Buffer.alloc(marker.length + 8);
      chunk.writeUInt32BE(marker.length - 4, 0);
      marker.copy(chunk, 4);
      chunk.writeUInt32BE(crc32(marker), chunk.length - 4);
      const thirdPng = Buffer.concat([TEST_PNG.subarray(0, -12), chunk, TEST_PNG.subarray(-12)]);
      for (const number of ['02', '03']) {
        await fs.writeFile(
          path.join(folder, `${setName} - ${number}.md`),
          number === '02' ? MANAGEMENT_SECRET : '# Third',
        );
        await fs.writeFile(
          path.join(folder, `${setName} - ${number}.png`),
          number === '03' ? thirdPng : TEST_PNG,
        );
      }
      const listed = (await callTool(root, 'list_collections', { projectPath })) as CollectionResult;
      const id = listed.collections[0]!.preparedBundles[0]!.id;
      const opens = vi.spyOn(fs, 'open');
      const reads = vi.spyOn(fs, 'readFile');
      const response = await protocolCall(toolsFor(root), name, {
        ...(name === 'get_bundle' ? { id } : { projectPath }),
        bundleNumbers: [3, 1],
      });
      expect(response.result?.isError).toBe(false);
      const result = JSON.parse(response.result!.content[0]!.text!);
      expect(result.bundles).toMatchObject([
        { bundleNumber: 1, imageContentIndex: 1 },
        { bundleNumber: 3, imageContentIndex: 2 },
      ]);
      expect(response.result?.content).toHaveLength(3);
      for (const row of result.bundles)
        expect(response.result!.content[row.imageContentIndex]!.data).toBe(
          (row.bundleNumber === 1 ? TEST_PNG : thirdPng).toString('base64'),
        );
      expect(JSON.stringify(response)).not.toContain(MANAGEMENT_SECRET);
      for (const [file] of [...opens.mock.calls, ...reads.mock.calls])
        expect(String(file)).not.toMatch(/ - 02\.(md|png)$/);
    },
  );

  it('refuses missing selected parts instead of returning a matching part from an older export', async () => {
    const root = await workspace();
    const projectPath = await writeProject(root, projectData());
    const older = await writeBundle(projectPath, 'Review - 260913-110000');
    await fs.writeFile(path.join(older, `${path.basename(older)} - 03.md`), '# Old third part');
    await writeBundle(projectPath);
    const response = await protocolCall(toolsFor(root), 'get_latest_bundle', {
      projectPath,
      bundleNumbers: [3],
    });
    expect(response.result?.isError).toBe(true);
    expect(response.result?.content[0]?.text).toContain('not present in this saved export');
    expect(JSON.stringify(response)).not.toContain('Old third part');
  });

  it.each(['get_bundle', 'get_latest_bundle'])(
    '%s refuses a selected Markdown part that disappears before its payload read',
    async (name) => {
      const root = await workspace();
      const projectPath = await writeProject(root, projectData());
      await writeBundle(projectPath, 'Review - 260913-110000', '# Stale older text');
      const newest = await writeBundle(projectPath, undefined, '# Selected newest text');
      const listed = (await callTool(root, 'list_collections', { projectPath })) as CollectionResult;
      const id = listed.collections[0]!.preparedBundles.find(
        (set) => set.setName === path.basename(newest),
      )!.id;
      const target = path.join(newest, `${path.basename(newest)} - 01.md`);
      const open = fs.open;
      let removed = false;
      vi.spyOn(fs, 'open').mockImplementation(async (...args) => {
        if (String(args[0]) === target && !removed) {
          await fs.unlink(target);
          removed = true;
        }
        return open(...args);
      });
      const response = await protocolCall(toolsFor(root), name, {
        ...(name === 'get_bundle' ? { id } : { projectPath }),
        bundleNumbers: [1],
        includeImages: false,
      });
      expect(removed).toBe(true);
      expect(response.result?.isError).toBe(true);
      expect(JSON.stringify(response)).not.toContain('Stale older text');
    },
  );

  it('refuses a selected export whose Markdown disappears after discovery', async () => {
    const root = await workspace();
    const projectPath = await writeProject(root, projectData());
    await writeBundle(projectPath, 'Review - 260913-110000', '# Stale older text');
    const newest = await writeBundle(projectPath);
    const target = path.join(newest, `${path.basename(newest)} - 01.md`);
    const opendir = fs.opendir;
    let visits = 0;
    vi.spyOn(fs, 'opendir').mockImplementation(async (...args) => {
      // Discovery has already confirmed Markdown on the first visit. Remove it
      // before the selected export's payload inventory, using the real directory.
      if (String(args[0]) === newest && ++visits === 2) await fs.unlink(target);
      return opendir(...args);
    });
    const response = await protocolCall(toolsFor(root), 'get_latest_bundle', {
      projectPath,
      bundleNumbers: [1],
    });
    expect(visits).toBe(2);
    expect(response.result?.isError).toBe(true);
    expect(JSON.stringify(response)).not.toContain('Stale older text');
  });

  it.each(['get_bundle', 'get_latest_bundle'])(
    '%s reports an image disappearing before its payload read as unavailable',
    async (name) => {
      const root = await workspace();
      const projectPath = await writeProject(root, projectData());
      const folder = await writeBundle(projectPath, undefined, '# Retained Markdown');
      const listed = (await callTool(root, 'list_collections', { projectPath })) as CollectionResult;
      const id = listed.collections[0]!.preparedBundles[0]!.id;
      const target = path.join(folder, `${path.basename(folder)} - 01.png`);
      const open = fs.open;
      let removed = false;
      vi.spyOn(fs, 'open').mockImplementation(async (...args) => {
        if (String(args[0]) === target && !removed) {
          await fs.unlink(target);
          removed = true;
        }
        return open(...args);
      });
      const response = await protocolCall(
        toolsFor(root),
        name,
        name === 'get_bundle' ? { id } : { projectPath },
      );
      expect(removed).toBe(true);
      expect(response.result?.isError).toBe(false);
      expect(response.result?.content).toHaveLength(1);
      const result = JSON.parse(response.result!.content[0]!.text!);
      expect(result).toMatchObject({
        imagesIncluded: 0,
        imagesOmitted: 0,
        imagesUnavailable: 1,
        bundles: [{ markdown: '# Retained Markdown', image: 'unavailable' }],
      });
      expect(result.bundles[0]).not.toHaveProperty('imageOmissionReason');
      expect(result.notes.join(' ')).toContain('no longer available');
    },
  );

  it.each(
    [[], [1, 1], [0], [1000], [1.5], ['1'], '1', Array.from({ length: 101 }, (_, i) => i + 1)].map(
      (bundleNumbers) => ({ bundleNumbers }),
    ),
  )('rejects invalid selection %j before any directory scan', async ({ bundleNumbers }) => {
    const root = await workspace();
    const directories = vi.spyOn(fs, 'opendir');
    for (const name of ['get_bundle', 'get_latest_bundle']) {
      const response = await protocolCall(toolsFor(root), name, {
        ...(name === 'get_bundle' ? { id: `b_${'1'.repeat(32)}` } : {}),
        bundleNumbers,
      });
      expect(response.result?.isError).toBe(true);
    }
    expect(directories).not.toHaveBeenCalled();
  });

  it('provides a metadata-only part action and a targeted retry for Markdown omitted by the shared budget', async () => {
    const root = await workspace();
    const projectPath = await writeProject(root, projectData());
    const folder = await writeBundle(projectPath, undefined, 'abcdef');
    await fs.writeFile(path.join(folder, `${path.basename(folder)} - 02.md`), 'ghijkl');
    const listed = (await callTool(root, 'list_collections', { projectPath })) as CollectionResult;
    const id = listed.collections[0]!.preparedBundles[0]!.id;
    const tools = createMcpTools(
      { enabled: () => true, workspacePath: () => root, appVersion: () => 'test' },
      { maxMarkdownBytes: 8, maxImages: 0 },
    );
    const inspection = await protocolCall(tools, 'inspect_bundle', { id });
    const row = JSON.parse(inspection.result!.content[0]!.text!).bundles[1];
    expect(row.next).toEqual({
      tool: 'get_bundle',
      arguments: { id, bundleNumbers: [2], includeImages: false },
    });
    const full = await protocolCall(tools, 'get_bundle', { id });
    const result = JSON.parse(full.result!.content[0]!.text!);
    expect(result.bundles[0]).toMatchObject({
      image: 'omitted-too-large',
      imageOmissionReason: 'count-limit',
    });
    expect(result.bundles[1]).toMatchObject({ markdownOmitted: true, markdownBytes: 0, next: row.next });
    const retry = await protocolCall(tools, row.next.tool, row.next.arguments);
    expect(JSON.parse(retry.result!.content[0]!.text!).bundles).toMatchObject([
      { bundleNumber: 2, markdown: 'ghijkl', markdownBytes: 6 },
    ]);
    const byteTools = createMcpTools(
      { enabled: () => true, workspacePath: () => root, appVersion: () => 'test' },
      { maxImageBytes: 1 },
    );
    const byteLimited = await protocolCall(byteTools, 'get_bundle', { id, bundleNumbers: [1] });
    expect(JSON.parse(byteLimited.result!.content[0]!.text!).bundles[0].imageOmissionReason).toBe(
      'byte-limit',
    );
  });

  it('inspects ordered saved file sizes without opening payloads, changing files or claiming freshness', async () => {
    const root = await workspace();
    const projectPath = await writeProject(root, projectData());
    const markdown = '# Saved ünicode';
    const folder = await writeBundle(projectPath, undefined, markdown);
    const setName = path.basename(folder);
    await fs.writeFile(path.join(folder, `${setName} - 02.md`), '# Text only');
    const listed = (await callTool(root, 'list_collections', { projectPath })) as CollectionResult;
    const id = listed.collections[0]!.preparedBundles[0]!.id;
    const before = await savedFiles(root);
    const opens = vi.spyOn(fs, 'open');
    const reads = vi.spyOn(fs, 'readFile');
    const response = await protocolCall(toolsFor(root), 'inspect_bundle', { id });
    expect(response.result?.isError).toBe(false);
    expect(response.result?.content).toHaveLength(1);
    const result = JSON.parse(response.result!.content[0]!.text!);
    expect(result).toMatchObject({
      id,
      sourceKind: 'saved-export',
      preparedAtBasis: 'filename-local-time',
      freshness: 'unknown',
      contentVerified: false,
      summary: {
        bundleCount: 2,
        imageCount: 1,
        markdownBytes: Buffer.byteLength(markdown) + Buffer.byteLength('# Text only'),
        imageBytes: TEST_PNG.length,
        sizeMetadataComplete: true,
      },
      bundles: [
        {
          bundleNumber: 1,
          markdown: { status: 'not-read', bytes: Buffer.byteLength(markdown) },
          image: { status: 'not-read', bytes: TEST_PNG.length },
        },
        {
          bundleNumber: 2,
          markdown: { status: 'not-read', bytes: Buffer.byteLength('# Text only') },
          image: null,
        },
      ],
      readLimits: { maxImages: 10, maxImageBytes: 5_000_000, maxTotalImageBytes: 20_000_000 },
      next: { tool: 'get_bundle', arguments: { id } },
    });
    expect(JSON.stringify(result)).not.toContain(markdown);
    for (const [target] of [...opens.mock.calls, ...reads.mock.calls])
      expect(String(target).startsWith(folder + path.sep)).toBe(false);
    opens.mockRestore();
    reads.mockRestore();
    expect(await savedFiles(root)).toEqual(before);
    const full = await protocolCall(toolsFor(root), 'get_bundle', { id });
    expect(full.result?.content[1]?.data).toBe(TEST_PNG.toString('base64'));
  });

  it('reports unavailable file metadata without hiding readable siblings or opening payloads', async () => {
    const root = await workspace();
    const projectPath = await writeProject(root, projectData());
    const folder = await writeBundle(projectPath);
    const listed = (await callTool(root, 'list_collections', { projectPath })) as CollectionResult;
    const id = listed.collections[0]!.preparedBundles[0]!.id;
    const deniedPath = path.join(folder, `${path.basename(folder)} - 01.png`);
    const lstat = fs.lstat.bind(fs);
    vi.spyOn(fs, 'lstat').mockImplementation((candidate, options) => {
      if (String(candidate) === deniedPath)
        return Promise.reject(Object.assign(new Error('access denied'), { code: 'EACCES' }));
      return lstat(candidate, options);
    });
    const opens = vi.spyOn(fs, 'open');
    const reads = vi.spyOn(fs, 'readFile');
    const response = await protocolCall(toolsFor(root), 'inspect_bundle', { id });
    expect(response.result?.isError).toBe(false);
    expect(JSON.parse(response.result!.content[0]!.text!)).toMatchObject({
      summary: {
        bundleCount: 1,
        imageCount: 1,
        markdownBytes: Buffer.byteLength('# Saved bundle'),
        imageBytes: null,
        sizeMetadataComplete: false,
      },
      bundles: [
        {
          bundleNumber: 1,
          markdown: { status: 'not-read', bytes: Buffer.byteLength('# Saved bundle') },
          image: { status: 'unavailable', bytes: null },
        },
      ],
    });
    for (const [target] of [...opens.mock.calls, ...reads.mock.calls])
      expect(String(target).startsWith(folder + path.sep)).toBe(false);
  });

  it('does not certify invalid image bytes and rejects stale or disabled inspection', async () => {
    const root = await workspace();
    const projectPath = await writeProject(root, projectData());
    const folder = await writeBundle(projectPath, undefined, '# Saved', Buffer.from('not PNG'));
    const listed = (await callTool(root, 'list_collections', { projectPath })) as CollectionResult;
    const id = listed.collections[0]!.preparedBundles[0]!.id;
    let enabled = true;
    const tools = createMcpTools({
      enabled: () => enabled,
      workspacePath: () => root,
      appVersion: () => 'test',
    });
    const response = await protocolCall(tools, 'inspect_bundle', { id });
    expect(JSON.parse(response.result!.content[0]!.text!)).toMatchObject({
      contentVerified: false,
      bundles: [{ image: { status: 'not-read', bytes: 7 } }],
    });
    enabled = false;
    expect((await protocolCall(tools, 'inspect_bundle', { id })).result?.isError).toBe(true);
    enabled = true;
    await fs.rename(folder, folder + '-removed');
    expect((await protocolCall(tools, 'inspect_bundle', { id })).result?.content[0]?.text).toBe(
      'bundle not found',
    );
    expect((await protocolCall(tools, 'inspect_bundle', { id: '../outside' })).result?.isError).toBe(true);
  });

  it('does not inspect a saved export replaced by a link outside the workspace', async () => {
    const root = await workspace();
    const projectPath = await writeProject(root, projectData());
    const folder = await writeBundle(projectPath);
    const listed = (await callTool(root, 'list_collections', { projectPath })) as CollectionResult;
    const id = listed.collections[0]!.preparedBundles[0]!.id;
    const foreign = await workspace();
    await fs.writeFile(path.join(foreign, `${path.basename(folder)} - 01.md`), MANAGEMENT_SECRET);
    await fs.rename(folder, folder + '-old');
    await fs.symlink(foreign, folder, process.platform === 'win32' ? 'junction' : 'dir');
    const response = await protocolCall(toolsFor(root), 'inspect_bundle', { id });
    expect(response.result?.isError).toBe(true);
    expect(response.result?.content[0]?.text).toBe('bundle not found');
    expect(JSON.stringify(response)).not.toContain(MANAGEMENT_SECRET);
    expect(JSON.stringify(response)).not.toContain(foreign);
  });

  it('lists active projects and all collection states, with stable discoverable bundle ids and no writes', async () => {
    const root = await workspace();
    const project = projectData();
    project.collections.push({
      ...project.collections[0]!,
      id: '002-archived',
      name: 'Archived',
      archived: true,
    });
    const projectPath = await writeProject(root, project);
    const archived = projectData('archived-project');
    archived.status = 'archived';
    await writeProject(root, archived);
    await writeSecrets(root, projectPath);
    await writeBundle(projectPath);
    await writeBundle(projectPath, 'Archived - 260914-120000', '# Archived snapshot', null, '002-archived');
    const before = await savedFiles(root);
    expect(await callTool(root, 'list_projects')).toMatchObject({
      projects: [{ path: projectPath, name: 'Review', status: 'active' }],
    });
    const listed = (await callTool(root, 'list_collections', { projectPath })) as CollectionResult;
    expect(listed.collections).toMatchObject([
      { id: '001-collection', itemCount: 2, archived: false },
      { id: '002-archived', itemCount: 0, archived: true },
    ]);
    const id = listed.collections[0]!.preparedBundles[0]!.id;
    expect(id).toMatch(/^b_[0-9a-f]{32}$/);
    expect(
      ((await callTool(root, 'list_collections', { projectPath })) as CollectionResult).collections[0]!
        .preparedBundles[0]!.id,
    ).toBe(id);
    const tools = toolsFor(root);
    const read = await protocolCall(tools, 'get_bundle', { id });
    expect(read.result?.isError).toBe(false);
    expect(read.result?.content[0]?.text).toContain('# Saved bundle');
    expect(read.result?.content[1]).toEqual({
      type: 'image',
      mimeType: 'image/png',
      data: TEST_PNG.toString('base64'),
    });
    const archivedId = listed.collections[1]!.preparedBundles[0]!.id;
    expect(
      ((await callTool(root, 'get_bundle', { id: archivedId })) as BundleResult).bundles[0]!.markdown,
    ).toBe('# Archived snapshot');
    expect(((await callTool(root, 'get_latest_bundle')) as BundleResult).setName).toBe(
      'Review - 260913-120000',
    );
    expect(
      (
        (await callTool(root, 'get_latest_bundle', {
          projectPath,
          collectionId: '002-archived',
        })) as BundleResult
      ).setName,
    ).toBe('Archived - 260914-120000');
    expect(await savedFiles(root)).toEqual(before);
  });

  it('ignores staging, empty, malformed and far-future exports and resolves timestamp ties deterministically', async () => {
    const root = await workspace();
    const projectPath = await writeProject(root, projectData('a-project'));
    const second = await writeProject(root, projectData('b-project'));
    const exportsDirectory = path.join(projectPath, 'collections', '001-collection', 'exports');
    for (const name of [
      '.imnota-prompt-export-staging',
      'Review - 991231-235959',
      'Review - 260231-120000',
      'Review - 260915-120000',
      'not-an-export',
    ])
      await fs.mkdir(path.join(exportsDirectory, name));
    await fs.writeFile(path.join(exportsDirectory, 'Review - 260915-120000', 'unrelated.md'), 'not a bundle');
    await writeBundle(second);
    await writeBundle(projectPath);
    const listed = (await callTool(root, 'list_collections', { projectPath })) as CollectionResult;
    expect(listed.collections[0]!.preparedBundles.map((bundle) => bundle.setName)).toEqual([
      'Review - 260913-120000',
    ]);
    const latest = (await callTool(root, 'get_latest_bundle')) as BundleResult & { projectPath: string };
    expect(latest.projectPath).toBe(projectPath);
    await writeBundle(second, 'Review - 260914-120000', '# Newer');
    expect(((await callTool(root, 'get_latest_bundle')) as BundleResult).setName).toBe(
      'Review - 260914-120000',
    );
    expect(((await callTool(root, 'get_latest_bundle', { projectPath })) as BundleResult).setName).toBe(
      'Review - 260913-120000',
    );
  });

  it('rejects a plausible forged future name with local-time parsing and a five-minute allowance', async () => {
    const root = await workspace();
    const projectPath = await writeProject(root, projectData());
    const now = new Date(2026, 9, 4, 12, 0, 0).getTime();
    const current = `Review - ${formatPromptTimestamp(new Date(now))}`;
    const allowed = `Review - ${formatPromptTimestamp(new Date(now + 5 * 60_000))}`;
    for (const name of [current, allowed, 'Injected - 261005-120000', 'Injected - 261004-120501'])
      await writeBundle(projectPath, name, name, null);
    const tools = createMcpTools({
      enabled: () => true,
      workspacePath: () => root,
      appVersion: () => 'test',
      now: () => now,
    });
    const listed = await protocolCall(tools, 'list_collections', { projectPath });
    expect(
      JSON.parse(listed.result!.content[0]!.text!).collections[0].preparedBundles.map(
        (bundle: { setName: string }) => bundle.setName,
      ),
    ).toEqual([allowed, current]);
    const latest = await protocolCall(tools, 'get_latest_bundle');
    expect(JSON.parse(latest.result!.content[0]!.text!).setName).toBe(allowed);
  });

  it.each(['ino', 'dev'] as const)(
    'rejects colliding Number %s identities during an actual PNG bundle read',
    async (field) => {
      const root = await workspace();
      const projectPath = await writeProject(root, projectData());
      const folder = await writeBundle(projectPath);
      const target = path.join(folder, 'Review - 260913-120000 - 01.png');
      const replacement = path.join(root, 'replacement.png');
      const original = path.join(root, 'original.png');
      const moved = path.join(root, 'opened.png');
      await fs.writeFile(replacement, TEST_PNG);
      const own = 9851624189743415n;
      const foreign = own + 1n;
      expect(Number(own)).toBe(Number(foreign));
      const other = field === 'ino' ? 'dev' : 'ino';
      const open = fs.open.bind(fs);
      let read = false;
      const closed = vi.fn();
      vi.spyOn(fs, 'open').mockImplementation(async (...args) => {
        if (String(args[0]) !== target) return open(...args);
        await fs.rename(target, original);
        await fs.rename(replacement, target);
        const handle = await open(...args);
        await fs.rename(target, moved);
        await fs.rename(original, target);
        const stat = handle.stat.bind(handle);
        handle.stat = (async (options?: { bigint?: boolean }) => {
          const value = options?.bigint ? await stat({ bigint: true }) : await stat();
          Object.assign(
            value,
            options?.bigint ? { [field]: foreign, [other]: 7n } : { [field]: Number(foreign), [other]: 7 },
          );
          return value;
        }) as typeof handle.stat;
        const originalRead = handle.read.bind(handle);
        handle.read = (async (...readArgs: Parameters<typeof handle.read>) => {
          read = true;
          return originalRead(...readArgs);
        }) as typeof handle.read;
        const close = handle.close.bind(handle);
        handle.close = async () => {
          await close();
          closed();
        };
        return handle;
      });
      const lstat = fs.lstat.bind(fs);
      vi.spyOn(fs, 'lstat').mockImplementation((async (file, options?: { bigint?: boolean }) => {
        const value = options?.bigint ? await lstat(file, { bigint: true }) : await lstat(file);
        if (String(file) === target) {
          // Initial identity matches; only the final path check distinguishes the restored file.
          const identity = read ? own : foreign;
          Object.assign(
            value,
            options?.bigint ? { [field]: identity, [other]: 7n } : { [field]: Number(identity), [other]: 7 },
          );
        }
        return value;
      }) as typeof fs.lstat);
      const response = await protocolCall(toolsFor(root), 'get_latest_bundle', { projectPath });
      expect(response.result?.isError).toBe(true);
      expect(response.result?.content).toHaveLength(1);
      expect(response.result?.content[0]?.text).toBe(BUNDLE_NOT_PREPARED);
      expect(read).toBe(true);
      expect(closed).toHaveBeenCalledOnce();
      expect(await fs.readFile(target)).toEqual(TEST_PNG);
      expect(await fs.readFile(moved)).toEqual(TEST_PNG);
    },
  );

  it('bounds discoverable set metadata and skips a corrupt linked newest set without following it', async () => {
    const root = await workspace();
    const projectPath = await writeProject(root, projectData());
    for (let day = 1; day <= 12; day++)
      await writeBundle(projectPath, `Review - 2609${String(day).padStart(2, '0')}-120000`, '# saved', null);
    const listed = (await callTool(root, 'list_collections', { projectPath })) as CollectionResult;
    expect(listed.collections[0]!.preparedBundles).toHaveLength(10);
    expect(listed.collections[0]!.preparedBundles[0]!.setName).toBe('Review - 260912-120000');
    const foreign = await workspace();
    const external = await writeBundle(foreign, 'Review - 260915-120000', 'foreign secret');
    const alias = path.join(
      projectPath,
      'collections',
      '001-collection',
      'exports',
      'Review - 260915-120000',
    );
    await fs.symlink(external, alias, process.platform === 'win32' ? 'junction' : 'dir');
    const latest = await protocolCall(toolsFor(root), 'get_latest_bundle', { projectPath });
    expect(latest.result?.isError).toBe(false);
    expect(latest.result?.content[0]?.text).toContain('Review - 260912-120000');
    expect(JSON.stringify(latest)).not.toContain('foreign secret');
  });

  it('rejects an export directory replaced with a junction while its image is opened', async () => {
    const root = await workspace();
    const projectPath = await writeProject(root, projectData());
    const folder = await writeBundle(projectPath);
    const foreign = await workspace();
    const foreignFolder = await writeBundle(foreign, 'Review - 260913-120000', 'foreign secret');
    const pngPath = path.join(folder, 'Review - 260913-120000 - 01.png');
    const originalOpen = fs.open.bind(fs);
    let replaced = false;
    vi.spyOn(fs, 'open').mockImplementation(async (target, flags, mode) => {
      if (!replaced && String(target) === pngPath) {
        await fs.rename(folder, `${folder}-held`);
        await fs.symlink(foreignFolder, folder, process.platform === 'win32' ? 'junction' : 'dir');
        replaced = true;
      }
      return originalOpen(target, flags, mode);
    });
    const response = await protocolCall(toolsFor(root), 'get_latest_bundle', { projectPath });
    expect(replaced).toBe(true);
    expect((await fs.lstat(folder)).isSymbolicLink()).toBe(true);
    expect(response.result?.isError).toBe(true);
    expect(response.result?.content).toHaveLength(1);
    expect(JSON.stringify(response)).not.toContain('foreign secret');
  });

  it('rejects project aliases, outside paths, reserved folders, unknown ids and malformed arguments without leaking them', async () => {
    const root = await workspace();
    const projectPath = await writeProject(root, projectData());
    const foreign = await workspace();
    const alias = path.join(root, 'alias');
    await fs.symlink(projectPath, alias, process.platform === 'win32' ? 'junction' : 'dir');
    const tools = toolsFor(root);
    for (const args of [
      { projectPath: foreign },
      { projectPath: alias },
      { projectPath: path.join(root, '.imnota-backups', 'snapshot') },
      { projectPath, unexpected: PAIRING_SECRET },
    ]) {
      const response = await protocolCall(tools, 'list_collections', args);
      expect(response.result?.isError).toBe(true);
      expect(JSON.stringify(response)).not.toContain(PAIRING_SECRET);
      expect(JSON.stringify(response)).not.toContain(foreign);
    }
    expect((await protocolCall(tools, 'get_bundle', { id: '../' + MANAGEMENT_SECRET })).result?.isError).toBe(
      true,
    );
    expect(
      (await protocolCall(tools, 'get_bundle', { id: 'b_' + '0'.repeat(32) })).result?.content[0]?.text,
    ).toBe('bundle not found');
    expect(
      (await protocolCall(tools, 'get_latest_bundle', { collectionId: '001-collection' })).result?.isError,
    ).toBe(true);
    expect(
      (await protocolCall(tools, 'get_latest_bundle', { projectPath, collectionId: '../secret' })).result
        ?.isError,
    ).toBe(true);
  });

  it('returns bounded image/Markdown omissions truthfully, validates PNGs, and accepts text-only sets', async () => {
    const root = await workspace();
    const projectPath = await writeProject(root, projectData());
    const folder = await writeBundle(projectPath, undefined, '1234567890');
    const setName = path.basename(folder);
    await fs.writeFile(path.join(folder, `${setName} - 02.md`), 'second');
    await fs.writeFile(path.join(folder, `${setName} - 02.png`), TEST_PNG);
    const tools = createMcpTools(
      { enabled: () => true, workspacePath: () => root, appVersion: () => 'test' },
      { maxImages: 1, maxMarkdownBytes: 10 },
    );
    const response = await protocolCall(tools, 'get_latest_bundle', { projectPath });
    const data = JSON.parse(response.result!.content[0]!.text!) as BundleResult;
    expect(data).toMatchObject({ imagesIncluded: 1, imagesOmitted: 1, markdownOmitted: 1 });
    expect(data.bundles[1]).toMatchObject({
      markdown: '',
      markdownOmitted: true,
      image: 'omitted-too-large',
    });
    expect(data.notes.join(' ')).toContain('too large');
    expect(response.result!.content.filter((content) => content.type === 'image')).toHaveLength(1);
    const tiny = createMcpTools(
      { enabled: () => true, workspacePath: () => root, appVersion: () => 'test' },
      { maxImageBytes: TEST_PNG.length - 1 },
    );
    expect(
      JSON.parse((await protocolCall(tiny, 'get_latest_bundle', { projectPath })).result!.content[0]!.text!)
        .imagesOmitted,
    ).toBe(2);
    const total = createMcpTools(
      { enabled: () => true, workspacePath: () => root, appVersion: () => 'test' },
      { maxTotalImageBytes: TEST_PNG.length },
    );
    expect(
      JSON.parse((await protocolCall(total, 'get_latest_bundle', { projectPath })).result!.content[0]!.text!)
        .imagesOmitted,
    ).toBe(1);
    await writeBundle(projectPath, 'Review - 260914-120000', '# damaged image', Buffer.from('not PNG'));
    expect(((await callTool(root, 'get_latest_bundle', { projectPath })) as BundleResult).imagesInvalid).toBe(
      1,
    );
    await writeBundle(projectPath, 'Review - 260915-120000', '# text only', null);
    expect((await callTool(root, 'get_latest_bundle', { projectPath })) as BundleResult).toMatchObject({
      imagesIncluded: 0,
      bundles: [{ markdown: '# text only', image: 'none' }],
    });
  });

  it('keeps an empty workspace and unprepared collection read-only and diagnoses damaged JSON safely', async () => {
    const root = await workspace();
    expect(await callTool(root, 'list_projects')).toEqual({ projects: [] });
    expect((await protocolCall(toolsFor(root), 'get_latest_bundle')).result?.content[0]?.text).toBe(
      BUNDLE_NOT_PREPARED,
    );
    const projectPath = await writeProject(root, projectData());
    expect(
      ((await callTool(root, 'list_collections', { projectPath })) as CollectionResult).collections[0]!
        .preparedBundles,
    ).toEqual([]);
    const before = await savedFiles(root);
    await protocolCall(toolsFor(root), 'get_latest_bundle', { projectPath });
    expect(await savedFiles(root)).toEqual(before);
    await fs.writeFile(path.join(projectPath, 'project.json'), '{' + PAIRING_SECRET);
    const response = await protocolCall(toolsFor(root), 'list_collections', { projectPath });
    expect(response.result?.isError).toBe(true);
    expect(JSON.stringify(response)).not.toContain(PAIRING_SECRET);
  });
});

describe('MCP wire protocol for prepared data', () => {
  it('initializes, lists, discovers and reads the identical PNG over real HTTP and stdio', async () => {
    const root = await workspace();
    const projectPath = await writeProject(root, projectData());
    await writeBundle(projectPath);
    const server = new LocalMcpServer({
      enabled: () => true,
      workspacePath: () => root,
      appVersion: () => 'test',
    });
    servers.push(server);
    const address = await server.sync({ port: 0 });
    const request = async (message: unknown) => {
      const response = await fetch(`http://127.0.0.1:${address!.port}/mcp`, {
        method: 'POST',
        body: JSON.stringify(message),
      });
      expect(response.status).toBe(200);
      return (await response.json()) as RpcResponse;
    };
    expect(
      await request({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: { protocolVersion: '2025-06-18' },
      }),
    ).toMatchObject({
      result: { protocolVersion: '2025-06-18', serverInfo: { name: 'imnota', version: 'test' } },
    });
    const listed = await request({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'list_collections', arguments: { projectPath } },
    });
    const collections = JSON.parse(listed.result!.content[0]!.text!) as CollectionResult;
    const id = collections.collections[0]!.preparedBundles[0]!.id;
    const message = {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'get_bundle', arguments: { id } },
    };
    const httpResponse = await request(message);
    const chunks: string[] = [];
    await server.startStdio(
      Readable.from([
        JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) +
          '\n' +
          JSON.stringify(message) +
          '\n',
      ]),
      new Writable({
        write(chunk, _encoding, done) {
          chunks.push(chunk.toString());
          done();
        },
      }),
    );
    const stdioResponse = JSON.parse(chunks.join('').trim()) as RpcResponse;
    expect(stdioResponse).toEqual(httpResponse);
    expect(httpResponse.result!.content[1]!.data).toBe(TEST_PNG.toString('base64'));
  });

  it('rejects malformed requests, large JSON, foreign Host/Origin and revoked opt-in over real HTTP', async () => {
    const root = await workspace();
    let enabled = true;
    const server = new LocalMcpServer({
      enabled: () => enabled,
      workspacePath: () => root,
      appVersion: () => 'test',
    });
    servers.push(server);
    const address = await server.sync({ port: 0 });
    const url = `http://127.0.0.1:${address!.port}/mcp`;
    for (const invalid of [null, [], 7, { jsonrpc: '2.0', id: {}, method: 'tools/list' }]) {
      const response = await fetch(url, { method: 'POST', body: JSON.stringify(invalid) });
      expect(await response.json()).toMatchObject({ error: { code: -32600 } });
    }
    const malformed = await fetch(url, { method: 'POST', body: '{' + PAIRING_SECRET });
    expect(malformed.status).toBe(400);
    expect(await malformed.text()).not.toContain(PAIRING_SECRET);
    // Observe the declared-size refusal before uploading. A fetch that continues
    // writing after the server's early response/close can expose ECONNRESET
    // instead of the 413. Streamed-body limits have separate real HTTP coverage
    // in mcp-transport.test.ts; do not retry or accept a reset as this result.
    const huge = await new Promise<{ status: number | undefined; text: string }>((resolve, reject) => {
      const request = httpRequest(
        url,
        { method: 'POST', headers: { 'Content-Length': '1000001' } },
        (response) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk: Buffer) => chunks.push(chunk));
          response.on('error', reject);
          response.on('end', () =>
            resolve({ status: response.statusCode, text: Buffer.concat(chunks).toString('utf8') }),
          );
        },
      );
      request.on('error', reject);
      request.end();
    });
    expect(huge.status).toBe(413);
    expect(JSON.parse(huge.text)).toEqual({ error: 'JSON-RPC request exceeds the read limit.' });
    // Undici may replace Host; send the wire header explicitly to exercise DNS-rebinding protection.
    const foreignHostStatus = await new Promise<number | undefined>((resolve, reject) => {
      const request = httpRequest(
        url,
        { method: 'POST', headers: { Host: 'foreign.example' } },
        (response) => {
          response.resume();
          response.on('end', () => resolve(response.statusCode));
        },
      );
      request.on('error', reject);
      request.end('{}');
    });
    expect(foreignHostStatus).toBe(403);
    const emptyOriginStatus = await new Promise<number | undefined>((resolve, reject) => {
      const request = httpRequest(
        url,
        { method: 'POST', headers: ['Host', `127.0.0.1:${address!.port}`, 'Origin', ''] },
        (response) => {
          response.resume();
          response.on('end', () => resolve(response.statusCode));
        },
      );
      request.on('error', reject);
      request.end('{}');
    });
    expect(emptyOriginStatus).toBe(403);
    expect(
      (await fetch(url, { method: 'POST', headers: { origin: 'http://localhost' }, body: '{}' })).status,
    ).toBe(403);
    enabled = false;
    expect(
      (
        await fetch(url, {
          method: 'POST',
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: 'list_projects' },
          }),
        })
      ).status,
    ).toBe(403);
  });

  it('reloads real settings between calls in one stdio session and fails closed', async () => {
    const profile = await workspace();
    const settingsFile = path.join(profile, 'settings.json');
    const firstRoot = await workspace();
    const secondRoot = await workspace();
    const firstProject = await writeProject(firstRoot, projectData('first-project'));
    const secondProject = await writeProject(secondRoot, projectData('second-project'));
    const save = (enabled: unknown, workspacePath: unknown) =>
      fs.writeFile(
        settingsFile,
        JSON.stringify({
          workspacePath,
          preferences: { ...DEFAULT_PREFERENCE_SETTINGS, agentAccess: { enabled } },
        }),
      );
    await save(true, firstRoot);
    const server = new LocalMcpServer(
      { enabled: () => true, workspacePath: () => firstRoot, appVersion: () => 'test' },
      settingsFile,
    );
    const input = new PassThrough();
    let reply: (response: RpcResponse) => void;
    const session = server.startStdio(
      input,
      new Writable({
        write(chunk, _encoding, done) {
          reply(JSON.parse(chunk.toString()));
          done();
        },
      }),
    );
    let id = 0;
    const call = (name = 'list_projects', args = {}) =>
      new Promise<RpcResponse>((resolve) => {
        reply = resolve;
        input.write(
          JSON.stringify({
            jsonrpc: '2.0',
            id: ++id,
            method: 'tools/call',
            params: { name, arguments: args },
          }) + '\n',
        );
      });
    const projects = (response: RpcResponse) =>
      JSON.parse(response.result!.content[0]!.text!).projects.map(
        (project: { path: string }) => project.path,
      );
    try {
      expect(projects(await call())).toEqual([firstProject]);
      await save(false, firstRoot);
      expect((await call()).error?.message).toBe('Local agent access is off.');
      await save(true, secondRoot);
      expect(projects(await call())).toEqual([secondProject]);
      expect((await call('list_collections', { projectPath: firstProject })).result?.isError).toBe(true);
      for (const corrupt of [
        '{',
        '{}',
        JSON.stringify({ preferences: { agentAccess: { enabled: 'true' } } }),
      ]) {
        await save(true, firstRoot);
        expect(projects(await call())).toEqual([firstProject]);
        await fs.writeFile(settingsFile, corrupt);
        expect((await call()).error?.message).toBe('Local agent access is off.');
      }
      await save(true, firstRoot);
      expect(projects(await call())).toEqual([firstProject]);
      await fs.unlink(settingsFile);
      expect((await call()).error?.message).toBe('Local agent access is off.');
      await save(true, 'relative/root');
      expect((await call()).result?.isError).toBe(true);
      await fs.unlink(settingsFile);
      await fs.mkdir(settingsFile);
      expect((await call()).error?.message).toBe('Local agent access is off.');
    } finally {
      input.end();
      await session;
    }
  });

  it('rejects later stdio reads after opt-in is revoked, and bounds text responses', async () => {
    const root = await workspace();
    let enabled = true;
    const chunks: string[] = [];
    const server = new LocalMcpServer({
      enabled: () => enabled,
      workspacePath: () => root,
      appVersion: () => 'test',
    });
    const first = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' });
    const second = JSON.stringify({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'list_projects' },
    });
    await server.startStdio(
      Readable.from([first + '\n' + second + '\n']),
      new Writable({
        write(chunk, _encoding, done) {
          chunks.push(chunk.toString());
          enabled = false;
          done();
        },
      }),
    );
    expect(JSON.parse(chunks[1]!).error.message).toBe('Local agent access is off.');
    expect((await protocolCall(toolsFor(root, false), 'list_projects')).result?.isError).toBe(true);
    const tool = {
      name: 'oversized',
      description: '',
      inputSchema: {},
      handle: async () => ({ text: 'x'.repeat(5_000_001) }),
    };
    const response = await protocolCall([tool], 'oversized');
    expect(response.result?.isError).toBe(true);
    expect(response.result?.content[0]?.text).toContain('exceeds the read limit');
    expect(JSON.stringify(response).length).toBeLessThan(1000);
  });
});

it('refreshes a private search index between calls after saved text changes', async () => {
  const root = await workspace();
  const projectPath = await writeProject(root, projectData());
  const search = toolsFor(root).find((tool) => tool.name === 'search_saved_text')!;
  const first = (await search.handle({ query: 'Full notes markdown' })) as { results: unknown[] };
  expect(first.results).toHaveLength(1);
  await fs.writeFile(
    path.join(projectPath, 'collections/001-collection/text/notes.md'),
    'Updated saved text',
  );
  const updated = (await search.handle({ query: 'Updated saved text' })) as { results: unknown[] };
  expect(updated.results).toHaveLength(1);
  const removed = (await search.handle({ query: 'Full notes markdown' })) as { results: unknown[] };
  expect(removed.results).toHaveLength(0);
});

it('closes active client connections when local agent access stops', async () => {
  const server = new LocalMcpServer({
    enabled: () => true,
    workspacePath: () => null,
    appVersion: () => 'test',
  });
  let closed!: () => void;
  const close = vi.fn((done: () => void) => {
    closed = done;
  });
  const closeAllConnections = vi.fn(() => closed());
  Reflect.set(server, 'http', { close, closeAllConnections });
  const stopped = server.stop();
  expect(close).toHaveBeenCalledOnce();
  expect(closeAllConnections).toHaveBeenCalledOnce();
  await stopped;
});
