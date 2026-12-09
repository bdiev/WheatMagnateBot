package dev.onfocus.addon.explore;

import dev.onfocus.addon.auth.MicrosoftLogin;
import meteordevelopment.meteorclient.systems.accounts.Account;
import meteordevelopment.meteorclient.systems.accounts.Accounts;
import meteordevelopment.meteorclient.systems.accounts.types.MicrosoftAccount;
import meteordevelopment.meteorclient.utils.network.MeteorExecutor;
import net.minecraft.client.session.Session;

import java.io.IOException;
import java.util.Locale;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Consumer;

import static meteordevelopment.meteorclient.MeteorClient.mc;

/**
 * A fresh Microsoft session when a server turns the old one away. The game's access token lasts
 * about a day; past that every join fails with "Invalid session" however often it's retried. The
 * login saved for the active Minecraft profile is renewed for it; with
 * none for the player in game, a Microsoft account of theirs on Meteor's Accounts screen is.
 */
public final class SessionRefresh {
    /** A failed refresh (or no login to refresh from) is tried again this much later. */
    public static final long RETRY_MS = 5 * 60_000L;

    public record Result(boolean refreshed, String message) {}

    private static volatile boolean running;
    private static long lastAttemptAt;

    private SessionRefresh() {}

    /** Whether a disconnect reason means the session is no good, rather than the server being down or full. */
    public static boolean isInvalidSession(String reason) {
        if (reason == null) return false;
        String text = reason.toLowerCase(Locale.ROOT);
        return text.contains("invalid session") || text.contains("failed to verify username")
            || text.contains("multiplayer.disconnect.unverified_username") || text.contains("disconnect.loginfailedinfo.invalidsession");
    }

    /** A refresh or login is under way: connecting now would use the old session. */
    public static boolean running() {
        return running;
    }

    /** Whether a refresh may start now: none running, and the last one long enough ago. */
    public static boolean due(long now) {
        return !running && (lastAttemptAt == 0 || now - lastAttemptAt >= RETRY_MS);
    }

    /**
     * Refreshes the session of the player in game in the background; done hears how it went, on the
     * game's thread. False if one couldn't be started (one is running, or the last was too recent).
     */
    public static boolean start(Consumer<Result> done) {
        long now = System.currentTimeMillis();
        if (!due(now)) return false;
        lastAttemptAt = now;
        Session session = mc.getSession();
        String username = session.getUsername();
        UUID profileId = session.getUuidOrNull();
        MicrosoftLogin.Saved saved = null;
        String readError = null;
        if (profileId != null) {
            try {
                saved = MicrosoftLogin.load(profileId);
            } catch (IOException e) {
                readError = "Couldn't read the saved login for %s: %s".formatted(username, e.getMessage());
            }
        }
        if (saved != null) {
            MicrosoftLogin.Saved login = saved;
            run(done, () -> {
                MicrosoftLogin.Tokens tokens = MicrosoftLogin.refresh(login.refreshToken());
                // Keep the rotated token even if Xbox or Minecraft is temporarily unavailable.
                keepLogin(new MicrosoftLogin.Saved(login.username(), login.uuid(), tokens.refreshToken()));
                MicrosoftLogin.Profile profile = MicrosoftLogin.minecraftProfile(tokens.accessToken());
                requireProfile(profileId, profile);
                return profile;
            }, "Refreshed the Microsoft session for %s", session);
            return true;
        }
        MicrosoftAccount account = meteorAccount(profileId);
        if (account == null) {
            done.accept(new Result(false, readError != null ? readError : "No saved Microsoft login for %s".formatted(username)));
            return true;
        }
        running = true;
        MeteorExecutor.execute(() -> {
            try {
                if (!account.fetchInfo()) {
                    finish(done, new Result(false, "Meteor's saved Microsoft login for %s was refused".formatted(username)));
                    return;
                }
                mc.execute(() -> {
                    try {
                        Accounts.get().save();
                        if (mc.getSession() != session || !matchesProfile(profileId, account.getCache().uuid)) {
                            finish(done, new Result(false, "The Minecraft profile changed during refresh"));
                        } else if (account.login()) {
                            finish(done, new Result(true, "Refreshed the Microsoft session for %s (Meteor's account)".formatted(account.getUsername())));
                        } else {
                            finish(done, new Result(false, "The game couldn't apply the new session for %s".formatted(username)));
                        }
                    } catch (RuntimeException e) {
                        finish(done, new Result(false, "Refreshing the session for %s failed: %s".formatted(username, e.getMessage())));
                    }
                });
            } catch (RuntimeException e) {
                finish(done, new Result(false, "Refreshing the session for %s failed: %s".formatted(username, e.getMessage())));
            }
        });
        return true;
    }

    /**
     * A new login by device code ({@code .ms-login}): code gets the code to show, done how it went.
     * The game switches to the account logged in, and the login is kept for refreshing it later.
     */
    public static boolean login(Consumer<MicrosoftLogin.DeviceCode> code, Consumer<Result> done) {
        return login(code, done, null);
    }

    public static boolean loginForCurrentProfile(Consumer<MicrosoftLogin.DeviceCode> code, Consumer<Result> done) {
        return login(code, done, mc.getSession());
    }

    private static boolean login(Consumer<MicrosoftLogin.DeviceCode> code, Consumer<Result> done, Session expectedSession) {
        if (running) return false;
        run(done, () -> {
            MicrosoftLogin.DeviceCode deviceCode = MicrosoftLogin.requestCode();
            mc.execute(() -> code.accept(deviceCode));
            MicrosoftLogin.Tokens tokens = MicrosoftLogin.awaitApproval(deviceCode);
            MicrosoftLogin.Profile profile = MicrosoftLogin.minecraftProfile(tokens.accessToken());
            if (expectedSession != null) requireProfile(expectedSession.getUuidOrNull(), profile);
            keepLogin(new MicrosoftLogin.Saved(profile.username(), profile.uuid(), tokens.refreshToken()));
            return profile;
        }, "Logged in as %s: the session now refreshes by itself when it runs out", expectedSession);
        return true;
    }

    private interface Step {
        MicrosoftLogin.Profile get() throws IOException, InterruptedException, MicrosoftLogin.LoginException;
    }

    /** Runs a login off the game's thread, then puts its session in the game on it. */
    private static void run(Consumer<Result> done, Step step, String success, Session expectedSession) {
        running = true;
        Thread thread = new Thread(() -> {
            try {
                MicrosoftLogin.Profile profile = step.get();
                mc.execute(() -> {
                    if (expectedSession != null && mc.getSession() != expectedSession) {
                        finish(done, new Result(false, "The Minecraft profile changed during login"));
                        return;
                    }
                    Result result;
                    try {
                        Account.setSession(new Session(profile.username(), MicrosoftLogin.profileId(profile.uuid()), profile.accessToken(),
                            Optional.empty(), Optional.empty(), Session.AccountType.MSA));
                        result = new Result(true, success.formatted(profile.username()));
                    } catch (RuntimeException e) {
                        result = new Result(false, "Got a new Microsoft token for %s, but the game didn't take it: %s".formatted(profile.username(), e.getMessage()));
                    }
                    finish(done, result);
                });
            } catch (MicrosoftLogin.LoginException e) {
                finish(done, new Result(false, e.getMessage()));
            } catch (IOException e) {
                finish(done, new Result(false, "Couldn't reach Microsoft: " + e.getMessage()));
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                finish(done, new Result(false, "The login was interrupted"));
            } catch (RuntimeException e) {
                finish(done, new Result(false, "The login failed: " + e));
            }
        }, "OnFocus Microsoft login");
        thread.setDaemon(true);
        thread.start();
    }

    private static void finish(Consumer<Result> done, Result result) {
        mc.execute(() -> {
            running = false;
            done.accept(result);
        });
    }

    private static MicrosoftAccount meteorAccount(UUID profileId) {
        for (Account<?> candidate : Accounts.get()) {
            if (candidate instanceof MicrosoftAccount microsoft && matchesProfile(profileId, microsoft.getCache().uuid)) return microsoft;
        }
        return null;
    }

    private static boolean matchesProfile(UUID profileId, String candidate) {
        if (profileId == null || candidate == null) return false;
        try {
            return profileId.equals(MicrosoftLogin.profileId(candidate));
        } catch (IllegalArgumentException e) {
            return false;
        }
    }

    private static void requireProfile(UUID profileId, MicrosoftLogin.Profile profile) throws MicrosoftLogin.LoginException {
        if (!matchesProfile(profileId, profile.uuid())) {
            throw new MicrosoftLogin.LoginException("Signed in as %s. Approve access with the Microsoft account for the current Minecraft profile."
                .formatted(profile.username()));
        }
    }

    private static void keepLogin(MicrosoftLogin.Saved login) throws MicrosoftLogin.LoginException {
        try {
            MicrosoftLogin.save(login);
        } catch (IOException e) {
            throw new MicrosoftLogin.LoginException("Couldn't save the Microsoft login: " + e.getMessage());
        }
    }
}
