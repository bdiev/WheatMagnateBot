package dev.onfocus.addon.modules;

import dev.onfocus.addon.InventoryLock;
import dev.onfocus.addon.OnFocusAddon;
import meteordevelopment.meteorclient.MeteorClient;
import meteordevelopment.meteorclient.events.game.GameLeftEvent;
import meteordevelopment.meteorclient.events.game.ReceiveMessageEvent;
import meteordevelopment.meteorclient.events.packets.PacketEvent;
import meteordevelopment.meteorclient.events.world.TickEvent;
import meteordevelopment.meteorclient.settings.BoolSetting;
import meteordevelopment.meteorclient.settings.IntSetting;
import meteordevelopment.meteorclient.settings.ProvidedStringSetting;
import meteordevelopment.meteorclient.settings.Setting;
import meteordevelopment.meteorclient.settings.SettingGroup;
import meteordevelopment.meteorclient.settings.StringListSetting;
import meteordevelopment.meteorclient.settings.StringSetting;
import meteordevelopment.meteorclient.systems.modules.Module;
import meteordevelopment.meteorclient.utils.player.ChatUtils;
import meteordevelopment.meteorclient.utils.player.InvUtils;
import meteordevelopment.meteorclient.utils.player.Rotations;
import meteordevelopment.orbit.EventHandler;
import net.minecraft.block.BarrelBlock;
import net.minecraft.block.entity.BarrelBlockEntity;
import net.minecraft.block.entity.BlockEntity;
import net.minecraft.block.entity.ChestBlockEntity;
import net.minecraft.client.gui.screen.ingame.HandledScreen;
import net.minecraft.entity.player.PlayerInventory;
import net.minecraft.item.ItemStack;
import net.minecraft.item.Items;
import net.minecraft.network.packet.c2s.play.ChatCommandSignedC2SPacket;
import net.minecraft.network.packet.c2s.play.CloseHandledScreenC2SPacket;
import net.minecraft.network.packet.c2s.play.CommandExecutionC2SPacket;
import net.minecraft.network.packet.s2c.play.BlockEventS2CPacket;
import net.minecraft.network.packet.s2c.play.BlockUpdateS2CPacket;
import net.minecraft.network.packet.s2c.play.OpenScreenS2CPacket;
import net.minecraft.network.packet.s2c.play.PlaySoundS2CPacket;
import net.minecraft.registry.entry.RegistryEntry;
import net.minecraft.screen.GenericContainerScreenHandler;
import net.minecraft.screen.ScreenHandler;
import net.minecraft.screen.ScreenHandlerType;
import net.minecraft.screen.slot.Slot;
import net.minecraft.screen.slot.SlotActionType;
import net.minecraft.sound.SoundCategory;
import net.minecraft.sound.SoundEvent;
import net.minecraft.sound.SoundEvents;
import net.minecraft.util.Hand;
import net.minecraft.util.hit.BlockHitResult;
import net.minecraft.util.math.BlockPos;
import net.minecraft.util.math.Direction;
import net.minecraft.util.math.Vec3d;
import net.minecraft.world.World;
import net.minecraft.world.chunk.WorldChunk;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import java.util.stream.Stream;

/**
 * Pearl Loader request driven by one bind. There is a Pearl Loader per base: the bases setting
 * lists each base's word and its loader account, and a press asks at the active base (set in the
 * settings or with .pearl-load &lt;word&gt;). The module follows the request's stage from the
 * whispers it gets, even while it is off, so a "/w WheatMagnate base" typed by hand counts too:
 * <ul>
 *   <li>No request: a press opens a menu of the bases (with base-menu, when there are several);
 *       the picked one becomes the active base, its word is whispered to the WheatMagnate bot and
 *       the module waits. Without the menu the active base is asked for at once.</li>
 *   <li>Waiting (queued, or the loader is on its way): a press only turns waiting on or off;
 *       "load" is not sent again.</li>
 *   <li>Ready (the loader whispered one of its "/r ..." prompts; a sound plays): a press
 *       whispers "yes" to the loader, whether the module was on or off.</li>
 * </ul>
 * The stage is dropped when the loader or WheatMagnate reports that the request ended, on
 * leaving the server, or once the loader can no longer be waiting for the answer.
 * <p>
 * A "/r yes" or "/w loader yes" typed by hand counts as the answer too, at any base: the loader is
 * known by its prompt, whichever base is active and whether or not the bases setting lists it.
 * <p>
 * After the "yes", a listener that runs with the module off waits for the teleport, takes one
 * ender pearl from the nearest chest or barrel that has some, puts it in the hotbar and selects it.
 * Once that pearl is thrown, the hotbar item it pushed aside and the selected slot are put back.
 * With the whole inventory full, that item is put in the chest for the time being and taken back
 * from it after the throw. With hide-chest, the chest is used without its screen, lid or sound
 * showing on this client.
 */
public class PearlLoad extends Module {
    private static final Pattern WHISPER_PATTERN = Pattern.compile("^([A-Za-z0-9_]{1,16}) whispers: (.+)$", Pattern.DOTALL);
    private static final Pattern READY_PROMPT = Pattern.compile("\"/r [a-z]+\"", Pattern.CASE_INSENSITIVE);
    /** The loader leaves without the teleport. */
    private static final Pattern LOADER_ENDS = Pattern.compile("^Your ender pearl is not set\\.|I am leaving\\.$", Pattern.CASE_INSENSITIVE);
    /** WheatMagnate: the request is over, or was never taken. */
    private static final Pattern BOT_ENDS = Pattern.compile(
        "coordinates(?: at \"[^\"]+\")? are not configured|^Pearl Loader is not configured|^There is no Pearl Loader called"
            + "|^You have pearl chambers at several bases|^Pearl Loader unavailable:|queue is full|^Your place in the .+ queue expired"
            + "|request is cancelled\\.|^You left the .+ queue\\.|is no longer a Pearl Loader",
        Pattern.CASE_INSENSITIVE);
    private static final Pattern SEVERAL_BASES = Pattern.compile("^You have pearl chambers at several bases", Pattern.CASE_INSENSITIVE);
    /** WheatMagnate: the request is queued or the loader is on its way. */
    private static final Pattern BOT_WAITING = Pattern.compile(
        "^You are #\\d+ in the |is busy with .+ in the queue|^Your turn: |request is already in progress", Pattern.CASE_INSENSITIVE);
    /** The base a WheatMagnate whisper is about: Pearl Loader "farm", coordinates at "farm". */
    private static final Pattern NAMED_BASE = Pattern.compile("(?:Pearl Loader|at) \"([^\"]+)\"");

    /** A whisper typed by hand: "/w name text", or "/r text" to whoever whispered last. */
    private static final Pattern WHISPER_COMMAND = Pattern.compile("^(?:w|msg|tell|whisper|pm|m)\\s+([A-Za-z0-9_]{1,16})\\s+(.+)$", Pattern.CASE_INSENSITIVE | Pattern.DOTALL);
    private static final Pattern REPLY_COMMAND = Pattern.compile("^(?:r|reply)\\s+(.+)$", Pattern.CASE_INSENSITIVE | Pattern.DOTALL);
    /** What the loader takes for a "yes": READY_CONFIRMATIONS in features/pearlLoader/index.js, normalized as there. */
    private static final Set<String> CONFIRMATIONS = Stream.of(
        "yes", "y", "ye", "yea", "yeah", "yeh", "yah", "ya", "yep", "yup", "yas", "yessir", "yes sir",
        "yes please", "yeah sure", "yep sure", "ok", "okay", "okey", "k", "kk", "ok go", "sure", "sure thing",
        "of course", "ofc", "absolutely", "definitely", "certainly", "affirmative", "alright", "all right",
        "aight", "ready", "rdy", "im ready", "i am ready", "ready now", "go", "go go", "go ahead", "lets go",
        "do it", "lets do it", "send it", "sounds good", "bet", "fine", "cool", "roger", "roger that",
        "confirm", "confirmed", "please", "pls", "plz",
        "да", "ага", "угу", "ок", "окей", "го", "гоу", "давай", "да давай", "погнали", "готов", "готова",
        "конечно", "так", "так точно", "поехали"
    ).map(PearlLoad::normalizeConfirmation).collect(Collectors.toUnmodifiableSet());

    /** How long the teleport may take after the "yes". */
    private static final int TELEPORT_TIMEOUT_TICKS = 60 * 20;
    /** A move this long within one tick is the pearl teleport, not walking or flying. */
    private static final double TELEPORT_JUMP_SQ = 6 * 6;
    /** The server has to see the new position before a chest is clicked from it. */
    private static final int MIN_SETTLE_TICKS = 2;
    private static final int OPEN_TIMEOUT_TICKS = 40;
    /** The contents come in a packet right after the open one: a few ticks before reading them. */
    private static final int READ_DELAY_TICKS = 3;

    private final SettingGroup sgGeneral = settings.getDefaultGroup();

    private final Setting<String> botName = sgGeneral.add(new StringSetting.Builder()
        .name("bot-name")
        .description("The bot that takes the \"load\" whisper.")
        .defaultValue("WheatMagnate")
        .build()
    );

    private final Setting<List<String>> basesSetting = sgGeneral.add(new StringListSetting.Builder()
        .name("bases")
        .description("One line per base: its word=the Pearl Loader account there, for example base=2kk4. The word \"load\" whispers plain \"load\", which works while your chamber is at one base only.")
        .defaultValue("load=2kk4")
        .onChanged(value -> parsedBases = null)
        .build()
    );

    private final Setting<String> activeBase = sgGeneral.add(new ProvidedStringSetting.Builder()
        .name("active-base")
        .description("The base a press loads your pearl at: one of the words in bases. Also set with .pearl-load <word>.")
        .defaultValue("load")
        .supplier(() -> bases().stream().map(Base::word).toArray(String[]::new))
        .build()
    );

    private final Setting<Boolean> baseMenu = sgGeneral.add(new BoolSetting.Builder()
        .name("base-menu")
        .description("With several bases, a press opens a menu to pick one: 1-9 or a click; the wheel moves the selection and the bind again picks it, so a double press loads at the last base. Off: a press loads at the active base.")
        .defaultValue(true)
        .build()
    );

    private final Setting<Boolean> takePearl = sgGeneral.add(new BoolSetting.Builder()
        .name("take-pearl")
        .description("After the teleport, take one ender pearl from the nearest chest into the hotbar and select it; once it is thrown, put the hotbar back as it was.")
        .defaultValue(true)
        .build()
    );

    private final Setting<Boolean> hideChest = sgGeneral.add(new BoolSetting.Builder()
        .name("hide-chest")
        .description("Use the chest without its screen showing, and without its lid opening or its sound on this client.")
        .defaultValue(true)
        .visible(takePearl::get)
        .build()
    );

    private final Setting<Integer> searchRadius = sgGeneral.add(new IntSetting.Builder()
        .name("chest-radius")
        .description("How far from you, in blocks, a chest with pearls is looked for after the teleport. Only chests within reach are opened.")
        .defaultValue(5)
        .range(1, 6)
        .sliderRange(1, 6)
        .visible(takePearl::get)
        .build()
    );

    private final Setting<Integer> chestWait = sgGeneral.add(new IntSetting.Builder()
        .name("chest-wait")
        .description("How many ticks after the teleport to keep looking for a chest while the chunks around you arrive. It is opened as soon as one is found.")
        .defaultValue(40)
        .range(5, 200)
        .sliderRange(5, 100)
        .visible(takePearl::get)
        .build()
    );

    private final Setting<Boolean> readySound = sgGeneral.add(new BoolSetting.Builder()
        .name("ready-sound")
        .description("Play a sound when the Pearl Loader is ready for your answer.")
        .defaultValue(true)
        .build()
    );

    /** One base: the word whispered to the bot, and the loader account standing there. */
    public record Base(String word, String loader) { }

    private static final Pattern BASE_WORD = Pattern.compile("^[\\p{L}\\p{N}_-]{1,32}$");
    private static final Pattern ACCOUNT_NAME = Pattern.compile("^[A-Za-z0-9_]{1,16}$");
    private List<Base> parsedBases;

    /** Where the current request is, followed from whispers whether the module is on or off. */
    private enum Request { NONE, WAITING, READY }

    /** The loader waits two minutes for the answer: past that a "yes" would reach no one. */
    private static final long READY_TTL_MS = 2 * 60_000L;
    /** A queue place is held for 15 minutes; the walk to the pearl comes on top. */
    private static final long WAITING_TTL_MS = 25 * 60_000L;

    private Request request = Request.NONE;
    private long requestAt;
    /** The base the current request is for; the "yes" goes to its loader. */
    private Base requestBase;
    /** Everyone whose ready prompt is not answered yet (lowercase name) and when it came. */
    private final Map<String, Long> readyLoaders = new HashMap<>();
    /** Who whispered last: "/r" goes to them. */
    private String lastWhisperer;
    /** The base just picked in the menu, for the activation that follows. */
    private Base pickedBase;
    // Set when the module turns itself off, so that turning off sends nothing
    private boolean finished;

    private enum Phase { IDLE, AWAIT_TELEPORT, SETTLE, OPEN_CHEST, WAIT_SCREEN, AWAIT_THROW, RESTORE, RETRIEVE_OPEN, RETRIEVE_SCREEN }

    /** How many times taking the stashed item back may fail to open the chest. */
    private static final int RETRIEVE_ATTEMPTS = 5;
    /** The close sound and lid event come after the close: hidden for this long after it. */
    private static final long HIDE_AFTER_CLOSE_MS = 2000;

    private Phase phase = Phase.IDLE;
    private int phaseTicks;
    private Vec3d lastPos;
    private World lastWorld;
    private final Set<BlockPos> triedChests = new HashSet<>();
    private BlockPos openedChest;
    private int screenTicks;
    /** The selected hotbar slot when "yes" was sent. */
    private int prevSelected = -1;
    /** The hotbar slot the pearl was put in. */
    private int pearlSlot = -1;
    /** Where the item that was in {@link #pearlSlot} went (main inventory index), or -1 when the slot was empty. */
    private int displacedTo = -1;
    private ItemStack displaced = ItemStack.EMPTY;
    /** The chest the item from {@link #pearlSlot} was put in when the inventory was full, or null. */
    private BlockPos stashChest;
    private World stashWorld;
    private int stashSlot = -1;
    private int retrieveAttempts;
    private boolean retrieveWarned;

    // Read on the network thread: the next container screen is opened without being shown,
    // and the lid and sound of this chest are dropped until hideUntil
    private volatile boolean expectHiddenOpen;
    private volatile BlockPos hiddenChest;
    private volatile long hideUntil;

    public PearlLoad() {
        super(OnFocusAddon.CATEGORY, "pearl-load", "First press picks a base and whispers its word to WheatMagnate; once that base's loader is ready, the second press whispers \"yes\" to it. After the teleport it hands you one pearl from the nearest chest.");
        MeteorClient.EVENT_BUS.subscribe(new AfterLoadListener());
    }

    @Override
    public void onActivate() {
        finished = false;
        Base picked = pickedBase;
        pickedBase = null;
        if (mc.player == null || mc.getNetworkHandler() == null) {
            error("Not connected to a server.");
            finish();
            return;
        }
        expireStaleRequest();
        switch (request) {
            case READY -> {
                // The loader is already waiting for the answer (also for a request typed by hand)
                sendYes();
                finish();
            }
            case WAITING -> info("Already waiting for the Pearl Loader%s; press again once it is ready.", baseLabel(requestBase));
            default -> {
                if (picked == null && baseMenu.get() && bases().size() > 1) {
                    // Opened a moment later: a chat command that turned the module on still closes its own screen
                    mc.send(() -> {
                        if (mc.player != null && canPickBase()) mc.setScreen(new PearlBaseScreen(this, bases(), activeBaseEntry()));
                    });
                    finish();
                    return;
                }
                Base base = picked != null ? picked : activeBaseEntry();
                if (base == null) {
                    error("No active base: add one to bases as word=loader and pick it with .pearl-load <word>.");
                    finish();
                    return;
                }
                // A new request drops what was left of the last one, except an item still to take back from a chest
                if (stashChest == null) setPhase(Phase.IDLE);
                ChatUtils.sendPlayerMsg("/w " + botName.get().trim() + " " + base.word());
                requestBase = base;
                setRequest(Request.WAITING);
            }
        }
    }

    @Override
    public void onDeactivate() {
        if (finished) return;
        expireStaleRequest();
        if (request == Request.READY && mc.player != null && mc.getNetworkHandler() != null) sendYes();
        // Turned off while waiting: the request goes on, and a press once the loader is ready still answers it
    }

    /** Whether a new request can be made: none is waiting or ready to be answered. */
    boolean canPickBase() {
        expireStaleRequest();
        return request == Request.NONE;
    }

    /** The menu's pick: becomes the active base, and the request is made there. */
    void loadAt(Base base) {
        if (isActive() || !canPickBase()) {
            info("The Pearl Loader%s is already on a request.", baseLabel(requestBase));
            return;
        }
        activeBase.set(base.word());
        pickedBase = base;
        toggle();
    }

    /** Whispers "yes" to the loader and gets ready to hand out the pearl after the teleport. */
    private void sendYes() {
        // Whispered by name rather than /r, so a whisper from someone else in between can't take the "yes"
        Base base = requestBase != null ? requestBase : activeBaseEntry();
        if (base == null) {
            error("No base to answer: the loader is unknown.");
            setRequest(Request.NONE);
            return;
        }
        // Taken off first, so that this whisper is not also handled as one typed by hand
        readyLoaders.remove(base.loader().toLowerCase(Locale.ROOT));
        ChatUtils.sendPlayerMsg("/w " + base.loader() + " yes");
        setRequest(Request.NONE);
        awaitHandOut();
    }

    /** A command the player sent: a "yes" to a loader that is waiting for it starts the hand-out like a press does. */
    private void handleCommand(String command) {
        if (mc.player == null || mc.world == null) return;
        String to = lastWhisperer;
        String text;
        Matcher whisper = WHISPER_COMMAND.matcher(command.trim());
        Matcher reply = REPLY_COMMAND.matcher(command.trim());
        if (whisper.matches()) {
            to = whisper.group(1);
            text = whisper.group(2);
        } else if (reply.matches()) {
            text = reply.group(1);
        } else return;
        if (to == null || !isConfirmation(text)) return;

        Long readyAt = readyLoaders.remove(to.toLowerCase(Locale.ROOT));
        if (readyAt == null || System.currentTimeMillis() - readyAt > READY_TTL_MS) return;
        // A request at another base goes on
        if (request != Request.NONE && (requestBase == null || requestBase.loader().equalsIgnoreCase(to))) endRequest();
        awaitHandOut();
    }

    private static boolean isConfirmation(String text) {
        return text.trim().matches("\\++") || CONFIRMATIONS.contains(normalizeConfirmation(text));
    }

    /** As the loader does: no apostrophes or punctuation, and stretched letters count once ("Yesss!!" is "yes"). */
    private static String normalizeConfirmation(String text) {
        return text.toLowerCase(Locale.ROOT)
            .replaceAll("['\u2019`]", "")
            .replaceAll("[^\\p{L}\\p{N}]+", " ")
            .trim()
            .replaceAll("(\\p{L})\\1+", "$1");
    }

    /** The loader has its "yes": waits for the teleport to hand out the pearl. */
    private void awaitHandOut() {
        if (stashChest != null) {
            warning("Still waiting to take your %s back from the chest at %s: no pearl is handed out this time.", stashName(), shortPos(stashChest));
        } else if (takePearl.get()) {
            setPhase(Phase.IDLE); // drops what was left of the last hand-out
            prevSelected = mc.player.getInventory().selectedSlot;
            lastPos = mc.player.getPos();
            lastWorld = mc.world;
            setPhase(Phase.AWAIT_TELEPORT);
        }
    }

    private void setRequest(Request next) {
        request = next;
        requestAt = System.currentTimeMillis();
    }

    private void expireStaleRequest() {
        long age = System.currentTimeMillis() - requestAt;
        if ((request == Request.READY && age > READY_TTL_MS) || (request == Request.WAITING && age > WAITING_TTL_MS)) {
            setRequest(Request.NONE);
        }
    }

    /** Follows the request from the bots' whispers; subscribed while the module is off too. */
    private void handleWhisper(String sender, String text) {
        expireStaleRequest();
        lastWhisperer = sender;
        // Any loader's, also one missing from the bases setting or not of the active base
        String senderKey = sender.toLowerCase(Locale.ROOT);
        if (READY_PROMPT.matcher(text).find()) readyLoaders.put(senderKey, System.currentTimeMillis());
        else if (LOADER_ENDS.matcher(text).find()) readyLoaders.remove(senderKey);
        Base fromLoader = baseOfLoader(sender);
        if (fromLoader != null) {
            // While a request is on, only its own loader speaks for it
            if (request != Request.NONE && requestBase != null && !requestBase.loader().equalsIgnoreCase(sender)) return;
            if (READY_PROMPT.matcher(text).find()) {
                if (request != Request.READY) {
                    if (readySound.get()) mc.world.playSoundFromEntity(mc.player, mc.player, SoundEvents.UI_TOAST_IN, SoundCategory.MASTER, 1f, 1f);
                    if (!isActive()) info("Pearl Loader%s is ready: press the Pearl Load bind to confirm.", baseLabel(fromLoader));
                }
                requestBase = fromLoader;
                setRequest(Request.READY);
            } else if (request != Request.NONE && LOADER_ENDS.matcher(text).find()) {
                endRequest();
            }
            return;
        }
        if (!sender.equalsIgnoreCase(botName.get().trim())) return;
        Matcher named = NAMED_BASE.matcher(text);
        String namedWord = named.find() ? named.group(1).toLowerCase(Locale.ROOT) : null;
        // About another base than the request's (a request typed by hand meanwhile): not ours
        if (namedWord != null && request != Request.NONE && requestBase != null
            && !requestBase.word().equals("load") && !namedWord.equals(requestBase.word())) return;
        if (BOT_ENDS.matcher(text).find()) {
            if (SEVERAL_BASES.matcher(text).find()) {
                warning("Your chambers are at several bases: pick one with .pearl-load <word> (bases: %s).", baseWords());
            }
            if (request != Request.NONE) endRequest();
        } else if (request == Request.NONE && BOT_WAITING.matcher(text).find()) {
            // A request made by hand: waiting from now on, so a press won't ask again
            // Not necessarily the active base: when the bot doesn't name one, the loader's prompt will tell
            requestBase = namedWord != null ? baseOfWord(namedWord) : null;
            setRequest(Request.WAITING);
        }
    }

    /** The bases from the setting; lines that are not word=loader are left out. */
    public List<Base> bases() {
        List<Base> cached = parsedBases;
        if (cached != null) return cached;
        List<Base> list = new ArrayList<>();
        Set<String> words = new HashSet<>();
        for (String line : basesSetting.get()) {
            int split = line.indexOf('=');
            if (split < 0) continue;
            String word = line.substring(0, split).trim().toLowerCase(Locale.ROOT);
            String loader = line.substring(split + 1).trim();
            if (!BASE_WORD.matcher(word).matches() || !ACCOUNT_NAME.matcher(loader).matches() || !words.add(word)) continue;
            list.add(new Base(word, loader));
        }
        parsedBases = List.copyOf(list);
        return parsedBases;
    }

    private Base baseOfWord(String word) {
        String key = word.trim().toLowerCase(Locale.ROOT);
        return bases().stream().filter(base -> base.word().equals(key)).findFirst().orElse(null);
    }

    private Base baseOfLoader(String name) {
        return bases().stream().filter(base -> base.loader().equalsIgnoreCase(name)).findFirst().orElse(null);
    }

    /** The active base, or the only one there is. */
    private Base activeBaseEntry() {
        Base base = baseOfWord(activeBase.get());
        if (base == null && bases().size() == 1) base = bases().getFirst();
        return base;
    }

    public String baseWords() {
        List<Base> list = bases();
        return list.isEmpty() ? "none" : String.join(", ", list.stream().map(Base::word).toList());
    }

    /** {@code .pearl-load <word>}: false when no base has that word. */
    public boolean setActiveBase(String word) {
        Base base = baseOfWord(word);
        if (base == null) return false;
        activeBase.set(base.word());
        return true;
    }

    public String describeBases() {
        Base active = activeBaseEntry();
        return "Active base: " + (active == null ? "none" : active.word() + " (loader " + active.loader() + ")") + ". Bases: " + baseWords() + ".";
    }

    private static String baseLabel(Base base) {
        return base == null || base.word().equals("load") ? "" : " \"" + base.word() + "\"";
    }

    private void endRequest() {
        setRequest(Request.NONE);
        finish();
    }

    private void finish() {
        finished = true;
        if (isActive()) toggle();
    }

    private void setPhase(Phase next) {
        phase = next;
        phaseTicks = 0;
        if (next == Phase.IDLE) {
            triedChests.clear();
            openedChest = null;
            stashChest = null;
            stashWorld = null;
            stashSlot = -1;
            displaced = ItemStack.EMPTY;
            displacedTo = -1;
            expectHiddenOpen = false;
        }
    }

    /**
     * Runs with the module off too: it follows the request's whispers, and the pearl hand-out
     * happens after the "yes" turned the module off.
     */
    private class AfterLoadListener {
        @EventHandler
        private void onGameLeft(GameLeftEvent event) {
            setPhase(Phase.IDLE);
            setRequest(Request.NONE);
            requestBase = null;
            readyLoaders.clear();
            lastWhisperer = null;
        }

        @EventHandler
        private void onCommandSent(PacketEvent.Send event) {
            String command;
            if (event.packet instanceof CommandExecutionC2SPacket packet) command = packet.command();
            else if (event.packet instanceof ChatCommandSignedC2SPacket packet) command = packet.command();
            else return;
            mc.execute(() -> handleCommand(command));
        }

        @EventHandler
        private void onReceiveMessage(ReceiveMessageEvent event) {
            if (mc.player == null || mc.world == null) return;
            Matcher whisper = WHISPER_PATTERN.matcher(event.getMessage().getString());
            if (!whisper.matches()) return;
            handleWhisper(whisper.group(1), whisper.group(2).trim());
        }

        /** Comes on the network thread. */
        @EventHandler
        private void onPacket(PacketEvent.Receive event) {
            if (event.packet instanceof OpenScreenS2CPacket packet) {
                if (!expectHiddenOpen) return;
                expectHiddenOpen = false;
                ScreenHandlerType<?> type = packet.getScreenHandlerType();
                if (type != ScreenHandlerType.GENERIC_9X3 && type != ScreenHandlerType.GENERIC_9X6) return;
                // The handler alone, no screen: the contents packet that follows fills it, and clicks go to it
                event.cancel();
                int syncId = packet.getSyncId();
                mc.execute(() -> {
                    if (mc.player != null) mc.player.currentScreenHandler = type.create(syncId, mc.player.getInventory());
                });
            } else if (event.packet instanceof BlockEventS2CPacket packet) {
                if (hidesAt(Vec3d.ofCenter(packet.getPos()))) event.cancel();
            } else if (event.packet instanceof BlockUpdateS2CPacket packet) {
                // A barrel shows that it is open through its block state
                if (packet.getState().getBlock() instanceof BarrelBlock && hidesAt(Vec3d.ofCenter(packet.getPos()))) event.cancel();
            } else if (event.packet instanceof PlaySoundS2CPacket packet) {
                if (isContainerSound(packet.getSound()) && hidesAt(new Vec3d(packet.getX(), packet.getY(), packet.getZ()))) event.cancel();
            }
        }

        @EventHandler
        private void onTick(TickEvent.Post event) {
            if (phase == Phase.IDLE) return;
            if (mc.player == null || mc.world == null || mc.interactionManager == null) {
                setPhase(Phase.IDLE);
                return;
            }
            phaseTicks++;
            switch (phase) {
                case AWAIT_TELEPORT -> awaitTeleport();
                case SETTLE -> settle();
                case OPEN_CHEST -> openNearestChest();
                case WAIT_SCREEN -> takeFromChest();
                case AWAIT_THROW -> awaitThrow();
                case RESTORE -> restore();
                case RETRIEVE_OPEN -> retrieveOpen();
                case RETRIEVE_SCREEN -> retrieveFromChest();
                default -> { }
            }
        }
    }

    private void awaitTeleport() {
        Vec3d pos = mc.player.getPos();
        boolean jumped = mc.world != lastWorld || pos.squaredDistanceTo(lastPos) > TELEPORT_JUMP_SQ;
        lastPos = pos;
        lastWorld = mc.world;
        if (jumped) {
            setPhase(Phase.SETTLE);
            return;
        }
        if (phaseTicks > TELEPORT_TIMEOUT_TICKS) setPhase(Phase.IDLE);
    }

    /**
     * Right after the teleport: the chest is opened as soon as one with its block entity is in
     * reach, instead of after a fixed wait; the chunks around may still be arriving meanwhile.
     */
    private void settle() {
        if (phaseTicks < MIN_SETTLE_TICKS) return;
        if (mc.player.currentScreenHandler != mc.player.playerScreenHandler) return;
        if (nearestChest() != null) {
            setPhase(Phase.OPEN_CHEST);
            openNearestChest();
        } else if (phaseTicks >= chestWait.get()) {
            warning("No chest within %d blocks after the teleport.", searchRadius.get());
            setPhase(Phase.IDLE);
        }
    }

    private void openNearestChest() {
        // Something else is open (or the player is dragging an item): wait for it to be closed
        if (mc.player.currentScreenHandler != mc.player.playerScreenHandler) return;

        BlockPos chest = nearestChest();
        if (chest == null) {
            warning("No chest with ender pearls within reach.");
            setPhase(Phase.IDLE);
            return;
        }
        triedChests.add(chest);
        openedChest = chest;
        interactChest(chest);
        setPhase(Phase.WAIT_SCREEN);
    }

    /** Right-clicks the chest; with hide-chest, its screen, lid and sound are kept from showing. */
    private void interactChest(BlockPos chest) {
        boolean hide = hideChest.get();
        hiddenChest = hide ? chest : null;
        hideUntil = hide ? Long.MAX_VALUE : 0;
        expectHiddenOpen = hide;

        Vec3d center = Vec3d.ofCenter(chest);
        Vec3d eye = mc.player.getEyePos();
        Direction side = Direction.getFacing(eye.x - center.x, eye.y - center.y, eye.z - center.z);
        Vec3d at = center.add(side.getOffsetX() * 0.5, side.getOffsetY() * 0.5, side.getOffsetZ() * 0.5);
        BlockHitResult hit = new BlockHitResult(at, side, chest, false);
        Rotations.rotate(Rotations.getYaw(at), Rotations.getPitch(at), () -> mc.interactionManager.interactBlock(mc.player, Hand.MAIN_HAND, hit));
        screenTicks = 0;
    }

    /** Closes the open chest, whether its screen is shown or only its handler is open. */
    private void closeContainer() {
        expectHiddenOpen = false;
        if (mc.currentScreen instanceof HandledScreen<?>) {
            mc.player.closeHandledScreen();
        } else if (mc.player.currentScreenHandler != mc.player.playerScreenHandler) {
            mc.getNetworkHandler().sendPacket(new CloseHandledScreenC2SPacket(mc.player.currentScreenHandler.syncId));
            mc.player.currentScreenHandler = mc.player.playerScreenHandler;
        }
        if (hiddenChest != null) hideUntil = System.currentTimeMillis() + HIDE_AFTER_CLOSE_MS;
    }

    /** Within the hidden chest (a double chest's sound plays between its halves). */
    private boolean hidesAt(Vec3d pos) {
        BlockPos chest = hiddenChest;
        return chest != null && System.currentTimeMillis() < hideUntil && Vec3d.ofCenter(chest).squaredDistanceTo(pos) <= 1.5 * 1.5;
    }

    private static boolean isContainerSound(RegistryEntry<SoundEvent> sound) {
        SoundEvent event = sound.value();
        return event == SoundEvents.BLOCK_CHEST_OPEN || event == SoundEvents.BLOCK_CHEST_CLOSE
            || event == SoundEvents.BLOCK_BARREL_OPEN || event == SoundEvents.BLOCK_BARREL_CLOSE;
    }

    /**
     * Looks through the block entities of the chunks around, not every block in the cube: a
     * handful of chests instead of over a thousand block lookups.
     */
    private BlockPos nearestChest() {
        BlockPos origin = mc.player.getBlockPos();
        int radius = searchRadius.get();
        Vec3d eye = mc.player.getEyePos();
        BlockPos best = null;
        double bestDistance = Double.MAX_VALUE;
        for (int chunkX = (origin.getX() - radius) >> 4; chunkX <= (origin.getX() + radius) >> 4; chunkX++) {
            for (int chunkZ = (origin.getZ() - radius) >> 4; chunkZ <= (origin.getZ() + radius) >> 4; chunkZ++) {
                WorldChunk chunk = mc.world.getChunkManager().getWorldChunk(chunkX, chunkZ);
                if (chunk == null) continue;
                for (BlockEntity entity : chunk.getBlockEntities().values()) {
                    if (!(entity instanceof ChestBlockEntity) && !(entity instanceof BarrelBlockEntity)) continue;
                    BlockPos pos = entity.getPos();
                    if (Math.abs(pos.getX() - origin.getX()) > radius || Math.abs(pos.getY() - origin.getY()) > radius
                        || Math.abs(pos.getZ() - origin.getZ()) > radius) continue;
                    if (triedChests.contains(pos) || !mc.player.canInteractWithBlockAt(pos, 0)) continue;
                    double distance = Vec3d.ofCenter(pos).squaredDistanceTo(eye);
                    if (distance < bestDistance) {
                        bestDistance = distance;
                        best = pos.toImmutable();
                    }
                }
            }
        }
        return best;
    }

    private void takeFromChest() {
        ScreenHandler handler = mc.player.currentScreenHandler;
        if (!(handler instanceof GenericContainerScreenHandler container)) {
            // Didn't open (blocked, out of reach): the next nearest one
            if (phaseTicks > OPEN_TIMEOUT_TICKS) setPhase(Phase.OPEN_CHEST);
            return;
        }
        if (++screenTicks < READ_DELAY_TICKS) return;
        if (!handler.getCursorStack().isEmpty()) return;

        int chestSize = container.getRows() * 9;
        int pearlId = -1;
        for (int i = 0; i < chestSize; i++) {
            if (handler.getSlot(i).getStack().isOf(Items.ENDER_PEARL)) {
                pearlId = i;
                break;
            }
        }
        if (pearlId == -1) {
            skipOtherHalf();
            closeContainer();
            setPhase(Phase.OPEN_CHEST);
            return;
        }

        PlayerInventory inventory = mc.player.getInventory();
        int target = -1;
        if (inventory.getStack(prevSelected).isEmpty()) target = prevSelected;
        for (int i = 0; i < 9 && target == -1; i++) {
            if (inventory.getStack(i).isEmpty()) target = i;
        }
        int pearlCount = handler.getSlot(pearlId).getStack().getCount();
        displacedTo = -1;
        displaced = ItemStack.EMPTY;
        stashChest = null;
        stashSlot = -1;
        if (target == -1) {
            // A full hotbar: the selected slot's item moves to a free spot in the inventory until the pearl is thrown
            target = prevSelected;
            int free = -1;
            for (int i = 9; i < 36 && free == -1; i++) {
                if (inventory.getStack(i).isEmpty()) free = i;
            }
            if (free != -1) {
                displaced = inventory.getStack(target).copy();
                displacedTo = free;
                click(handler, playerSlotId(handler, target), 0);
                click(handler, playerSlotId(handler, free), 0);
            } else {
                // The whole inventory is full: the item waits in this chest until the pearl is thrown
                int slot = -1;
                for (int i = 0; i < chestSize && slot == -1; i++) {
                    if (handler.getSlot(i).getStack().isEmpty()) slot = i;
                }
                // A full chest with a single pearl: the item takes the pearl's place
                if (slot == -1 && pearlCount == 1) slot = pearlId;
                if (slot == -1) {
                    warning("Inventory full and no room in the chest at %s for your item: trying another chest.", shortPos(openedChest));
                    skipOtherHalf();
                    closeContainer();
                    setPhase(Phase.OPEN_CHEST);
                    return;
                }
                displaced = inventory.getStack(target).copy();
                stashChest = openedChest;
                stashWorld = mc.world;
                stashSlot = slot;
                retrieveAttempts = 0;
                retrieveWarned = false;
                int targetId = playerSlotId(handler, target);
                click(handler, targetId, 0);
                click(handler, slot, 0);
                if (slot == pearlId) {
                    // The click swapped them: the single pearl is on the cursor now
                    click(handler, targetId, 0);
                    handOut(target);
                    return;
                }
            }
        }

        int targetId = playerSlotId(handler, target);
        // Pick up the stack, drop exactly one into the hotbar slot, put the rest back
        click(handler, pearlId, 0);
        click(handler, targetId, 1);
        if (pearlCount > 1) click(handler, pearlId, 0);
        handOut(target);
    }

    private void handOut(int target) {
        closeContainer();
        if (stashChest != null) info("Inventory full: your %s waits in the chest and comes back once the pearl is thrown.", stashName());
        pearlSlot = target;
        InvUtils.swap(target, false);
        setPhase(Phase.AWAIT_THROW);
    }

    /** A double chest's other half opens the same contents: it is skipped too. */
    private void skipOtherHalf() {
        if (openedChest == null) return;
        for (Direction dir : Direction.Type.HORIZONTAL) {
            BlockPos other = openedChest.offset(dir);
            if (mc.world.getBlockEntity(other) instanceof ChestBlockEntity) triedChests.add(other);
        }
    }

    private void awaitThrow() {
        if (mc.player.getInventory().getStack(pearlSlot).isOf(Items.ENDER_PEARL)) return;
        setPhase(Phase.RESTORE);
    }

    private void restore() {
        // Moved only with the inventory closed and nothing on the cursor
        if (mc.player.currentScreenHandler != mc.player.playerScreenHandler) return;
        if (!mc.player.playerScreenHandler.getCursorStack().isEmpty()) return;

        if (stashChest != null) {
            setPhase(Phase.RETRIEVE_OPEN);
            return;
        }
        PlayerInventory inventory = mc.player.getInventory();
        if (displacedTo != -1 && inventory.getStack(pearlSlot).isEmpty()
            && ItemStack.areItemsAndComponentsEqual(inventory.getStack(displacedTo), displaced)) {
            if (!InventoryLock.claim(this, InventoryLock.WORK)) return; // next tick
            InvUtils.quickSwap().fromId(pearlSlot).to(displacedTo); // a swap: the cursor is never used
        }
        finishRestore();
    }

    private void finishRestore() {
        if (mc.player.getInventory().selectedSlot == pearlSlot && prevSelected != -1) InvUtils.swap(prevSelected, false);
        setPhase(Phase.IDLE);
    }

    /** Goes back into the chest that holds the item the pearl pushed out of a full inventory. */
    private void retrieveOpen() {
        if (mc.player.currentScreenHandler != mc.player.playerScreenHandler) return;
        if (!mc.player.playerScreenHandler.getCursorStack().isEmpty()) return;
        if (mc.world != stashWorld) {
            warning("Left the world with your %s still in the chest at %s.", stashName(), shortPos(stashChest));
            finishRestore();
            return;
        }
        if (!mc.player.canInteractWithBlockAt(stashChest, 0)) {
            if (!retrieveWarned) warning("Come back to the chest at %s to get your %s back.", shortPos(stashChest), stashName());
            retrieveWarned = true;
            return;
        }
        BlockEntity entity = mc.world.getBlockEntity(stashChest);
        if (!(entity instanceof ChestBlockEntity) && !(entity instanceof BarrelBlockEntity)) {
            warning("The chest at %s that held your %s is gone.", shortPos(stashChest), stashName());
            finishRestore();
            return;
        }
        if (++retrieveAttempts > RETRIEVE_ATTEMPTS) {
            warning("Couldn't open the chest at %s: your %s is still in it.", shortPos(stashChest), stashName());
            finishRestore();
            return;
        }
        interactChest(stashChest);
        setPhase(Phase.RETRIEVE_SCREEN);
    }

    private void retrieveFromChest() {
        ScreenHandler handler = mc.player.currentScreenHandler;
        if (!(handler instanceof GenericContainerScreenHandler container)) {
            if (phaseTicks > OPEN_TIMEOUT_TICKS) setPhase(Phase.RETRIEVE_OPEN);
            return;
        }
        if (++screenTicks < READ_DELAY_TICKS) return;
        if (!handler.getCursorStack().isEmpty()) return;

        int chestSize = container.getRows() * 9;
        int from = -1;
        if (stashSlot >= 0 && stashSlot < chestSize && isStashed(handler.getSlot(stashSlot).getStack())) from = stashSlot;
        for (int i = 0; i < chestSize && from == -1; i++) {
            if (isStashed(handler.getSlot(i).getStack())) from = i;
        }
        if (from == -1) {
            warning("Your %s is no longer in the chest at %s.", stashName(), shortPos(stashChest));
        } else if (mc.player.getInventory().getStack(pearlSlot).isEmpty()) {
            click(handler, from, 0);
            click(handler, playerSlotId(handler, pearlSlot), 0);
        } else {
            // Something took the pearl's slot meanwhile: anywhere in the inventory
            mc.interactionManager.clickSlot(handler.syncId, from, 0, SlotActionType.QUICK_MOVE, mc.player);
        }
        closeContainer();
        finishRestore();
    }

    private boolean isStashed(ItemStack stack) {
        return !stack.isEmpty() && ItemStack.areItemsAndComponentsEqual(stack, displaced);
    }

    private String stashName() {
        return displaced.isEmpty() ? "item" : displaced.getName().getString();
    }

    private static String shortPos(BlockPos pos) {
        return pos == null ? "?" : pos.getX() + ", " + pos.getY() + ", " + pos.getZ();
    }

    /** The handler's slot id of the player's inventory index (0-8 hotbar, 9-35 main). */
    private static int playerSlotId(ScreenHandler handler, int inventoryIndex) {
        for (Slot slot : handler.slots) {
            if (slot.inventory instanceof PlayerInventory && slot.getIndex() == inventoryIndex) return slot.id;
        }
        return -1;
    }

    private void click(ScreenHandler handler, int slotId, int button) {
        mc.interactionManager.clickSlot(handler.syncId, slotId, button, SlotActionType.PICKUP, mc.player);
    }
}
