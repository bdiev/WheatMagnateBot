package dev.onfocus.addon.modules;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import dev.onfocus.addon.OnFocusAddon;
import meteordevelopment.meteorclient.events.world.ServerConnectBeginEvent;
import meteordevelopment.meteorclient.events.world.TickEvent;
import meteordevelopment.meteorclient.settings.Setting;
import meteordevelopment.meteorclient.settings.SettingGroup;
import meteordevelopment.meteorclient.settings.StringSetting;
import meteordevelopment.meteorclient.systems.modules.Module;
import meteordevelopment.meteorclient.systems.modules.Modules;
import meteordevelopment.orbit.EventHandler;
import net.minecraft.client.gui.screen.multiplayer.ConnectScreen;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.UUID;

/**
 * Playing as one of the site's bots: on connecting to a server the site is told which profile this
 * game is logged in with. If it's a bot's, the site takes that bot offline (so it doesn't log back in
 * and kick you) and remembers whether it was online; once you leave, the bot comes back - only if it
 * was online before you joined.
 * <p>
 * While you play the site is reminded every {@link #HEARTBEAT_MS} ms; if the reminders stop (the game
 * crashed, the PC went off) the site gives the bot back by itself after a few minutes.
 */
public class BotHandoff extends Module {
    private static final long HEARTBEAT_MS = 20_000;
    /** How long out of the game (no connection, no connecting screen) counts as having left. */
    private static final long LEFT_GRACE_MS = 3_000;
    private static final Duration TIMEOUT = Duration.ofSeconds(10);

    private final SettingGroup sgGeneral = settings.getDefaultGroup();

    private final Setting<String> siteUrl = sgGeneral.add(new StringSetting.Builder()
        .name("site-url")
        .description("The site's address. Empty: the one set in Area Explorer.")
        .defaultValue("")
        .build()
    );

    private final Setting<String> siteToken = sgGeneral.add(new StringSetting.Builder()
        .name("site-token")
        .description("A mod token made on the site (Area Explorer > Mod Tokens). Empty: the one set in Area Explorer.")
        .defaultValue("")
        .build()
    );

    private final HttpClient http = HttpClient.newBuilder().connectTimeout(TIMEOUT).build();

    /** The profile being played and the server, while a session is reported to the site; null when none is. */
    private volatile String username;
    private String uuid, server;
    private long lastHeartbeat, lastInGame;

    public BotHandoff() {
        super(OnFocusAddon.CATEGORY, "bot-handoff", "Playing as one of the site's bots: the bot steps out while you're in and comes back when you leave, if it was online before.");
    }

    /** Always on: a bot left to come back mid-game would kick you, so a toggle only ever turns it on. */
    @Override
    public void toggle() {
        if (!isActive()) super.toggle();
    }

    @EventHandler
    private void onConnect(ServerConnectBeginEvent event) {
        // A new connection while one is reported (a reconnect): the same session goes on
        String name = mc.getSession().getUsername();
        UUID id = mc.getSession().getUuidOrNull();
        String address = event.address == null ? "" : event.address.getAddress() + (event.address.getPort() == 25565 ? "" : ":" + event.address.getPort());
        if (username != null && !username.equalsIgnoreCase(name)) end();
        username = name;
        uuid = id == null ? null : id.toString();
        server = address;
        lastInGame = lastHeartbeat = System.currentTimeMillis();
        send("begin", true);
    }

    @EventHandler
    private void onTick(TickEvent.Post event) {
        if (username == null) return;
        long now = System.currentTimeMillis();
        boolean connecting = mc.getNetworkHandler() != null || mc.currentScreen instanceof ConnectScreen;
        if (connecting) lastInGame = now;
        else if (now - lastInGame > LEFT_GRACE_MS) {
            end();
            return;
        }
        if (now - lastHeartbeat >= HEARTBEAT_MS) {
            lastHeartbeat = now;
            send("heartbeat", false);
        }
    }

    private void end() {
        send("end", true);
        username = null;
    }

    private void send(String action, boolean report) {
        String site = (siteUrl.get().isBlank() ? Modules.get().get(AreaExplorer.class).siteUrlSetting() : siteUrl.get()).trim().replaceAll("/+$", "");
        String token = (siteToken.get().isBlank() ? Modules.get().get(AreaExplorer.class).siteTokenSetting() : siteToken.get()).trim();
        if (site.isEmpty() || token.isEmpty()) {
            if (report && action.equals("begin")) warning("Set site-url and site-token (here or in Area Explorer) so the bot steps out while you play.");
            return;
        }
        JsonObject body = new JsonObject();
        body.addProperty("action", action);
        body.addProperty("username", username);
        if (uuid != null) body.addProperty("uuid", uuid);
        body.addProperty("server", server);
        HttpRequest request;
        try {
            request = HttpRequest.newBuilder(URI.create(site + "/api/mod/bot-handoff"))
                .timeout(TIMEOUT)
                .header("Authorization", "Bearer " + token)
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(body.toString(), StandardCharsets.UTF_8))
                .build();
        } catch (IllegalArgumentException e) {
            if (report) warning("The site address isn't valid: %s", site);
            return;
        }
        http.sendAsync(request, HttpResponse.BodyHandlers.ofString()).whenComplete((response, error) -> {
            if (!report) return;
            String message;
            if (error != null) message = "Couldn't reach the site: " + error.getMessage();
            else if (response.statusCode() == 401) message = "The site didn't take the token (wrong or revoked).";
            else if (response.statusCode() != 200) message = "The site answered HTTP " + response.statusCode() + ".";
            else message = describe(action, response.body());
            if (message != null) mc.execute(() -> info(message));
        });
    }

    /** What the site did, in words; null when there's nothing worth saying. */
    private static String describe(String action, String body) {
        JsonObject answer;
        try {
            answer = JsonParser.parseString(body).getAsJsonObject();
        } catch (RuntimeException e) {
            return null;
        }
        if (!answer.has("account") || answer.get("account").isJsonNull()) return null;
        String bot = answer.get("account").getAsString();
        boolean wasOnline = answer.has("wasOnline") && answer.get("wasOnline").getAsBoolean();
        if (action.equals("begin")) return wasOnline
            ? "You're playing as the bot " + bot + ": it stepped out and comes back when you leave."
            : "You're playing as the bot " + bot + ": it was offline and stays offline after you leave.";
        if (action.equals("end") && answer.has("restarted") && answer.get("restarted").getAsBoolean()) return "The bot " + bot + " is coming back online.";
        return null;
    }
}
