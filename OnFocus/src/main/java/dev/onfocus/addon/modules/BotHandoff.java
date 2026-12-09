package dev.onfocus.addon.modules;

import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import dev.onfocus.addon.OnFocusAddon;
import meteordevelopment.meteorclient.events.world.TickEvent;
import meteordevelopment.meteorclient.settings.Setting;
import meteordevelopment.meteorclient.settings.SettingGroup;
import meteordevelopment.meteorclient.settings.StringSetting;
import meteordevelopment.meteorclient.systems.modules.Module;
import meteordevelopment.meteorclient.systems.modules.Modules;
import meteordevelopment.orbit.EventHandler;
import net.minecraft.client.gui.screen.Screen;
import net.minecraft.client.gui.screen.multiplayer.ConnectScreen;
import net.minecraft.client.network.CookieStorage;
import net.minecraft.client.network.ServerAddress;
import net.minecraft.client.network.ServerInfo;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.UUID;
import java.util.function.Consumer;

/**
 * Playing as one of the site's bots. Connecting to a server with a bot's profile is held back: the
 * site is told, takes that bot offline (remembering whether it was online), and only once the bot has
 * left the server does the game connect - so neither of you kicks the other. When you leave, the bot
 * comes back, only if it was online before you joined.
 * <p>
 * While you play the site is reminded every {@link #HEARTBEAT_MS} ms; if the reminders stop (the game
 * crashed, the PC went off) the site gives the bot back by itself after a few minutes. If the site
 * can't be reached, or the bot doesn't leave within {@link #HOLD_LIMIT_MS} ms, the game connects anyway.
 * <p>
 * Always on: turning it off is ignored.
 */
public class BotHandoff extends Module {
    private static final long HEARTBEAT_MS = 20_000;
    /** How long out of the game (no connection, no connecting screen) counts as having left. */
    private static final long LEFT_GRACE_MS = 3_000;
    /** How often the site is asked whether the bot is out yet, while the connection is held. */
    private static final long POLL_MS = 500;
    /** The longest a connection is held for the bot to leave. */
    private static final long HOLD_LIMIT_MS = 15_000;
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
    private String username, uuid, server;
    private long lastHeartbeat, lastInGame;

    /** A connection held until the bot is out: what to connect with, and when to give up waiting. */
    private record Held(Screen parent, ServerAddress address, ServerInfo info, boolean quickPlay, CookieStorage cookies,
                        BotHandoffScreen screen, long deadline) {}
    private Held held;
    private boolean pollInFlight;
    private long nextPoll;
    /** Set while the held connection is let through, so it isn't held again. */
    private boolean letThrough;

    public BotHandoff() {
        super(OnFocusAddon.CATEGORY, "bot-handoff", "Playing as one of the site's bots: it leaves the server before you join and comes back when you leave, if it was online before.");
        // Meteor only ticks modules in a world otherwise: the held connection waits in the menus,
        // and leaving the server (back to the menus) is what tells the site the bot can come back
        runInMainMenu = true;
    }

    /** Always on: a bot left to come back mid-game would kick you, so a toggle only ever turns it on. */
    @Override
    public void toggle() {
        if (!isActive()) super.toggle();
    }

    /** Called as a connection starts: true if it's held (it'll be made later), false to go ahead. */
    public static boolean holdConnection(Screen parent, ServerAddress address, ServerInfo info, boolean quickPlay, CookieStorage cookies) {
        BotHandoff module = Modules.get().get(BotHandoff.class);
        return module != null && module.isActive() && module.hold(parent, address, info, quickPlay, cookies);
    }

    private boolean hold(Screen parent, ServerAddress address, ServerInfo info, boolean quickPlay, CookieStorage cookies) {
        if (letThrough) {
            letThrough = false;
            return false;
        }
        String name = mc.getSession().getUsername();
        UUID id = mc.getSession().getUuidOrNull();
        // A different profile than the one reported (switched accounts): that session's over
        if (username != null && !username.equalsIgnoreCase(name)) end();
        username = name;
        uuid = id == null ? null : id.toString();
        server = address.getAddress() + (address.getPort() == 25565 ? "" : ":" + address.getPort());
        lastInGame = lastHeartbeat = System.currentTimeMillis();
        if (site() == null) {
            warning("Set site-url and site-token (here or in Area Explorer) so a bot leaves before you join with its profile.");
            return false;
        }

        BotHandoffScreen screen = new BotHandoffScreen(this::cancelHeld);
        held = new Held(parent, address, info, quickPlay, cookies, screen, System.currentTimeMillis() + HOLD_LIMIT_MS);
        Held mine = held;
        mc.setScreen(screen);
        send("begin", answer -> onAnswer(mine, answer));
        return true;
    }

    /** The site's answer to begin or status, on the main thread; null if it couldn't be had. */
    private void onAnswer(Held mine, JsonObject answer) {
        if (held != mine) return;
        pollInFlight = false;
        if (answer == null) {
            connect();
            return;
        }
        if (!answer.has("account") || answer.get("account").isJsonNull()) {
            // Not a bot's profile: nothing to wait for
            connect();
            return;
        }
        String bot = answer.get("account").getAsString();
        if (answer.has("wasOnline")) {
            info(answer.get("wasOnline").getAsBoolean()
                ? "You're playing as the bot %s: it leaves the server now and comes back when you leave."
                : "You're playing as the bot %s: it was offline and stays offline after you leave.", bot);
        }
        if (!answer.has("ready") || answer.get("ready").getAsBoolean()) {
            connect();
            return;
        }
        mine.screen().setStatus("Waiting for the bot " + bot + " to leave the server...");
        nextPoll = System.currentTimeMillis() + POLL_MS;
    }

    /** Lets the held connection through. */
    private void connect() {
        Held h = held;
        held = null;
        pollInFlight = false;
        if (h == null) return;
        letThrough = true;
        try {
            ConnectScreen.connect(h.parent(), mc, h.address(), h.info(), h.quickPlay(), h.cookies());
        } finally {
            letThrough = false;
        }
    }

    /** Cancel on the waiting screen: back where you were; the session ends (the bot comes back) in a moment. */
    private void cancelHeld() {
        Held h = held;
        held = null;
        pollInFlight = false;
        if (h != null) mc.setScreen(h.parent());
    }

    @EventHandler
    private void onTick(TickEvent.Post event) {
        if (username == null) return;
        long now = System.currentTimeMillis();

        if (held != null) {
            lastInGame = now;
            if (now >= held.deadline()) {
                warning("The bot didn't leave in time - connecting anyway.");
                connect();
            } else if (!pollInFlight && nextPoll > 0 && now >= nextPoll) {
                pollInFlight = true;
                Held mine = held;
                send("status", answer -> onAnswer(mine, answer));
            }
            return;
        }

        boolean connecting = mc.getNetworkHandler() != null || mc.currentScreen instanceof ConnectScreen;
        if (connecting) lastInGame = now;
        else if (now - lastInGame > LEFT_GRACE_MS) {
            end();
            return;
        }
        if (now - lastHeartbeat >= HEARTBEAT_MS) {
            lastHeartbeat = now;
            send("heartbeat", null);
        }
    }

    private void end() {
        send("end", answer -> {
            if (answer != null && answer.has("restarted") && answer.get("restarted").getAsBoolean()) {
                info("The bot %s is coming back online.", answer.get("account").getAsString());
            }
        });
        username = null;
        nextPoll = 0;
    }

    /** The site's address, or null if the site or the token isn't set. */
    private String site() {
        String site = (siteUrl.get().isBlank() ? Modules.get().get(AreaExplorer.class).siteUrlSetting() : siteUrl.get()).trim().replaceAll("/+$", "");
        return site.isEmpty() || token().isEmpty() ? null : site;
    }

    private String token() {
        return (siteToken.get().isBlank() ? Modules.get().get(AreaExplorer.class).siteTokenSetting() : siteToken.get()).trim();
    }

    /** Sends one action; the answer (null on any failure) goes to {@code then} on the main thread. */
    private void send(String action, Consumer<JsonObject> then) {
        String site = site();
        if (site == null) {
            if (then != null) then.accept(null);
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
                .header("Authorization", "Bearer " + token())
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(body.toString(), StandardCharsets.UTF_8))
                .build();
        } catch (IllegalArgumentException e) {
            warning("The site address isn't valid: %s", site);
            if (then != null) then.accept(null);
            return;
        }
        http.sendAsync(request, HttpResponse.BodyHandlers.ofString()).whenComplete((response, error) -> {
            JsonObject answer = null;
            String problem = null;
            if (error != null) problem = "Couldn't reach the site: " + error.getMessage();
            else if (response.statusCode() == 401) problem = "The site didn't take the token (wrong or revoked).";
            else if (response.statusCode() != 200) problem = "The site answered HTTP " + response.statusCode() + ".";
            else {
                try {
                    answer = JsonParser.parseString(response.body()).getAsJsonObject();
                } catch (RuntimeException e) {
                    problem = "The site's answer couldn't be read.";
                }
            }
            JsonObject result = answer;
            String report = problem;
            mc.execute(() -> {
                if (report != null && !action.equals("heartbeat")) warning("Bot Handoff: %s", report);
                if (then != null) then.accept(result);
            });
        });
    }
}
