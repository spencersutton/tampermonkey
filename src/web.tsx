// Entry point of the web app: installs Temporal, Duration, Instant and
// monkeypatch globals before dynamically loading the app module graph so
// code-split chunks never evaluate before those globals exist.
import 'temporal-polyfill/global';
import './shared/monkeypatch';
import './shared/globals';

void import('./webMain');
