// Sessions of this app's own password login.
import { Db } from './db';

const now = () => Date.now() / 1000;

export class SessionStore extends Db {
  async addSession(id: string): Promise<void> {
    await this.run('INSERT INTO app_sessions (id, created) VALUES ($1, $2)', [id, now()]);
  }

  async hasSession(id: string, maxAge: Duration): Promise<boolean> {
    const cutoff = now() - maxAge.total('seconds');
    const row = await this.get<{ created: number }>(
      'SELECT created FROM app_sessions WHERE id = $1',
      [id],
    );
    if (row === null) {
      return false;
    }
    if (row.created <= cutoff) {
      await this.run('DELETE FROM app_sessions WHERE created <= $1', [cutoff]);
      return false;
    }
    return true;
  }

  async dropSession(id: string): Promise<void> {
    await this.run('DELETE FROM app_sessions WHERE id = $1', [id]);
  }
}
