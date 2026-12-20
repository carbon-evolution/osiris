import net from 'node:net';

/**
 * Node gives each address of a host 250 ms to connect before trying the next one. Feeds
 * hosted on another continent take longer than that, so every request to them failed with
 * ETIMEDOUT although the host was up (#139). Importing this module allows 2.5 s.
 */
net.setDefaultAutoSelectFamilyAttemptTimeout(2500);
