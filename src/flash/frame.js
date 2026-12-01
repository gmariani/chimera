/**
 * .chimera's Flash player frame (see index.html beside it): it waits for .chimera to send a movie, then plays it in
 * Ruffle (https://ruffle.rs), set so the movie reaches nothing outside itself. It loads before ruffle.js, which reads
 * these settings when it starts a player.
 *
 * The movie comes from the page that framed this one, as the bytes of the file .chimera opened: from nowhere else, and
 * by no address. Messages from anything but that page are ignored.
 */

window.RufflePlayer = {
    config: {
        // No requests: no loading other movies or files, no sockets, no sending data anywhere.
        allowNetworking: 'none',
        // getURL and navigateToURL go nowhere (and the frame couldn't open a window if they tried).
        openUrlMode: 'deny',
        // No calling into this page's JavaScript (ExternalInterface); its policy has no eval for it to use either.
        allowScriptAccess: false,
        // Only the player .chimera asks for: Ruffle doesn't go looking for <object> and <embed> to replace.
        polyfills: false,
        // Started from .chimera's own Play button, so it plays at once.
        autoplay: 'on',
        splashScreen: false,
        // Ruffle's own offer to save the movie is .chimera's Save button already.
        showSwfDownload: false,
        allowFullscreen: false,
        // A script that runs longer than this is stopped, as Flash Player did (Ruffle asks before going on).
        maxExecutionDuration: 15,
        letterbox: 'on',
        logLevel: 'error',
    },
};

let player = null;

window.addEventListener('message', (event) => {
    if (event.source !== window.parent) return;
    const movie = event.data?.movie;
    if (!(movie instanceof ArrayBuffer)) return;
    player?.remove();
    player = window.RufflePlayer.newest().createPlayer();
    document.body.append(player);
    void player.ruffle().load({ data: movie });
});

// Ready once ruffle.js has run: .chimera sends the movie then. (The frame has no origin of its own to name, and says
// nothing but this, so it goes to whatever framed it.)
window.addEventListener('load', () => window.parent.postMessage({ flashPlayer: 'ready' }, '*'));
