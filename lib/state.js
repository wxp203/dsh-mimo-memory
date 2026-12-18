import fs from 'node:fs';
import path from 'node:path';

/**
 * Non-authoritative operational state (job watermarks, schedules). Never stores memory bodies.
 * The journal lives outside the indexed Markdown scopes.
 */
export class StateStore {
  constructor(root) {
    this.dir = path.join(root, 'state');
    this.file = path.join(this.dir, 'jobs.json');
    this.data = { version: 1, sessions: {}, projects: {}, jobs: {} };
    this.load();
  }

  load() {
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      if (raw && typeof raw === 'object' && raw.version === 1) {
        this.data = {
          version: 1,
          sessions: raw.sessions && typeof raw.sessions === 'object' ? raw.sessions : {},
          projects: raw.projects && typeof raw.projects === 'object' ? raw.projects : {},
          jobs: raw.jobs && typeof raw.jobs === 'object' ? raw.jobs : {},
        };
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') this.error = error;
    }
  }

  session(id) {
    if (!this.data.sessions[id]) this.data.sessions[id] = { checkpointSeq: 0, fired: [] };
    return this.data.sessions[id];
  }

  project(id) {
    if (!this.data.projects[id]) this.data.projects[id] = {};
    return this.data.projects[id];
  }

  save() {
    fs.mkdirSync(this.dir, { recursive: true });
    const tmp = `${this.file}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
    try { fs.renameSync(tmp, this.file); }
    catch (error) {
      try { fs.unlinkSync(tmp); } catch {}
      throw error;
    }
    this.error = undefined;
  }
}
