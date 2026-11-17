import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Graphene from 'gi://Graphene';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as IBusManager from 'resource:///org/gnome/shell/misc/ibusManager.js';
import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import * as Layout from 'resource:///org/gnome/shell/ui/layout.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import { ItemType } from '../common/constants.js';
import { registerClass } from '../common/gjs.js';
import { Icon, loadIcon } from '../common/icons.js';
import { OpenClipboardDialogBehavior } from '../common/settings.js';
import { VERSION } from '../misc/compatibility.js';
import { ClipboardScrollView } from './clipboardScrollView.js';
import { ClipboardItemMenu } from './components/clipboardItemMenu.js';
import { ConfirmClearHistoryDialog } from './indicator.js';
import { CharacterItem } from './items/characterItem.js';
import { CodeItem } from './items/codeItem.js';
import { ColorItem } from './items/colorItem.js';
import { FileItem } from './items/fileItem.js';
import { FilesItem } from './items/filesItem.js';
import { ImageItem } from './items/imageItem.js';
import { LinkItem } from './items/linkItem.js';
import { TextItem } from './items/textItem.js';
import { CenterBox, CollapsibleHeaderLayout, FitConstraint } from './layout.js';
import { SearchEntry } from './searchEntry.js';

var __decorate =
	(this && this.__decorate) ||
	function (decorators, target, key, desc) {
		var c = arguments.length,
			r = c < 3 ? target : desc === null ? (desc = Object.getOwnPropertyDescriptor(target, key)) : desc,
			d;
		if (typeof Reflect === 'object' && typeof Reflect.decorate === 'function')
			r = Reflect.decorate(decorators, target, key, desc);
		else
			for (var i = decorators.length - 1; i >= 0; i--)
				if ((d = decorators[i])) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
		return (c > 3 && r && Object.defineProperty(target, key, r), r);
	};

const ANIMATION_TIME = 150;
let IncognitoButton = class IncognitoButton extends St.Button {
	ext;
	_incognitoIcon;
	_incognitoDisabledIcon;
	_icon;

	constructor(ext, props) {
		super({ ...props, toggle_mode: true, can_focus: true });
		this.ext = ext;
		this._incognitoIcon = loadIcon(ext, Icon.Incognito);
		this._incognitoDisabledIcon = loadIcon(ext, Icon.IncognitoDisabled);
		this._icon = new St.Icon({ gicon: this._incognitoDisabledIcon });
		this.child = this._icon;
		this.ext.settings.connectObject('changed::incognito', this.update.bind(this), this);
		this.connect('notify::checked', () => {
			this.ext.settings.set_boolean('incognito', this.checked);
			this.update();
		});
		this.update();
	}

	destroy() {
		this.ext.settings.disconnectObject(this);
		super.destroy();
	}

	update() {
		const incognito = this.ext.settings.get_boolean('incognito');
		this.checked = incognito;
		this._icon.gicon = incognito ? this._incognitoIcon : this._incognitoDisabledIcon;
	}
};
IncognitoButton = __decorate([registerClass()], IncognitoButton);
let ClipboardDialogHeader = class ClipboardDialogHeader extends St.Widget {
	ext;
	_headerLayout;
	_headerBox;
	_settingsButton;
	_incognitoButton;
	_clearButton;
	searchEntry;
	_headerVisible = true;

	constructor(ext) {
		super({
			style_class: 'dialog-header',
			clip_to_allocation: true,
			x_expand: true,
		});
		this.ext = ext;
		this._headerLayout = new CollapsibleHeaderLayout();
		this.layout_manager = this._headerLayout;
		this._headerBox = new CenterBox({ style_class: 'dialog-header-box', x_expand: true });
		this.add_child(this._headerBox);

		// Start
		this._settingsButton = new St.Button({
			style_class: 'dialog-header-icon-button',
			child: new St.Icon({ gicon: loadIcon(ext, Icon.Settings) }),
			can_focus: true,
		});
		this._settingsButton.connect('clicked', () => this.emit('open-settings'));
		this._headerBox.addPrefix(this._settingsButton);
		this._incognitoButton = new IncognitoButton(ext, { style_class: 'dialog-header-icon-button' });
		this._headerBox.addPrefix(this._incognitoButton);

		// Center
		this.searchEntry = new SearchEntry(ext);
		this.searchEntry.clutter_text.connect('key-focus-in', () => this.updateHeader(true));
		this._headerBox.centerWidget = this.searchEntry;

		// End
		this._clearButton = new St.Button({
			style_class: 'dialog-header-button',
			label: _('Clear'),
			can_focus: true,
		});
		this._clearButton.connect('clicked', () => this.emit('clear-history'));
		this._headerBox.addSuffix(this._clearButton);

		// Bind properties
		this.ext.settings.connectObject(
			'changed::auto-hide-search',
			() => this.updateHeader(!this.ext.settings.get_boolean('auto-hide-search'), false),
			this,
		);
		this.updateHeader(!this.ext.settings.get_boolean('auto-hide-search'), false);
	}

	destroy() {
		// The C-side cascade from super.destroy() runs vfunc_destroy only, never
		// these JS overrides, so destroy the children that own resources explicitly.
		this._incognitoButton?.destroy();
		this.searchEntry?.destroy();
		this.ext.settings.disconnectObject(this);
		super.destroy();
	}

	get headerVisible() {
		return this._headerVisible;
	}

	set showButtons(show) {
		this._settingsButton.visible = show;
		this._incognitoButton.visible = show;
		this._clearButton.visible = show;
	}

	updateHeader(show, animate = true) {
		if (this.searchEntry.text.length > 0) show = true;
		this._headerLayout.enableCollapse = this.ext.settings.get_boolean('auto-hide-search');
		// Notify only on a real change: the dialog restyles every item when
		// 'header-visible' fires, and this ran on every update. The `||` is kept as it
		// is -- the local fork shows the header once and never takes it back.
		const visible = this._headerVisible || show;
		if (visible !== this._headerVisible) {
			this._headerVisible = visible;
			this.notify('header-visible');
		}
		const value = Number(show);
		if (animate) {
			this.ease_property('@layout.expansion', value, {
				mode: Clutter.AnimationMode.EASE_OUT_QUAD,
				duration: 200,
			});
		} else {
			this._headerLayout.expansion = value;
		}
	}

	vfunc_navigate_focus(from, direction) {
		const res = super.vfunc_navigate_focus(from, direction);
		if (
			direction === St.DirectionType.UP ||
			direction === St.DirectionType.LEFT ||
			direction === St.DirectionType.RIGHT
		) {
			this.updateHeader(true);
		} else {
			this.updateHeader(res);
		}
		return res;
	}

	vfunc_map() {
		super.vfunc_map();
		this.updateHeader(!this.ext.settings.get_boolean('auto-hide-search'), false);
	}
};
ClipboardDialogHeader = __decorate(
	[
		registerClass({
			Properties: {
				'header-visible': GObject.ParamSpec.boolean(
					'header-visible',
					null,
					null,
					GObject.ParamFlags.READABLE,
					true,
				),
			},
			Signals: {
				'open-settings': {},
				'clear-history': {},
			},
		}),
	],
	ClipboardDialogHeader,
);
let ClipboardDialogFooter = class ClipboardDialogFooter extends St.BoxLayout {
	constructor(ext) {
		super({
			style_class: 'dialog-footer',
			y_align: Clutter.ActorAlign.END,
			x_expand: true,
			y_expand: true,
		});
		const settingsButton = new St.Button({
			style_class: 'dialog-footer-icon-button',
			child: new St.Icon({ gicon: loadIcon(ext, Icon.Settings) }),
			can_focus: true,
			x_align: Clutter.ActorAlign.START,
		});
		settingsButton.connect('clicked', () => this.emit('open-settings'));
		this.add_child(settingsButton);
		this.add_child(
			new IncognitoButton(ext, {
				style_class: 'dialog-footer-icon-button',
				x_align: Clutter.ActorAlign.START,
			}),
		);
		const clearButton = new St.Button({
			style_class: 'dialog-footer-button',
			label: _('Clear'),
			can_focus: true,
			x_align: Clutter.ActorAlign.END,
			x_expand: true,
		});
		clearButton.connect('clicked', () => this.emit('clear-history'));
		this.add_child(clearButton);
	}
};
ClipboardDialogFooter = __decorate(
	[
		registerClass({
			Signals: {
				'open-settings': {},
				'clear-history': {},
			},
		}),
	],
	ClipboardDialogFooter,
);
let ClipboardDialog = class ClipboardDialog extends St.Widget {
	ext;
	_grab = null;
	_opening = false;
	_closing = false;
	_destroyed = false;
	_warmedUp = false;
	_progressiveDone = false;
	_open = false;
	_updateCursor = true;
	_nextCursor = null;
	_cursor = null;
	_orientation = Clutter.Orientation.HORIZONTAL;
	_ibusManager;
	_monitorConstraint;
	_fitConstraint;
	_widthConstraint;
	_dialog;
	_header;
	_scrollView;
	_footer;
	_clipboardItemMenu;

	constructor(ext) {
		super({
			layout_manager: new Clutter.BinLayout(),
			x_align: Clutter.ActorAlign.FILL,
			y_align: Clutter.ActorAlign.FILL,
			x_expand: true,
			y_expand: true,
			visible: false,
			reactive: true,
		});
		this.ext = ext;
		this._monitorConstraint = new Layout.MonitorConstraint({ workArea: true });
		this.add_constraint(this._monitorConstraint);
		Main.layoutManager.modalDialogGroup.add_child(this);

		// Dialog
		this._dialog = new St.BoxLayout({
			orientation: Clutter.Orientation.VERTICAL,
			style_class: 'clipboard-dialog horizontal',
			x_align: Clutter.ActorAlign.FILL,
			y_align: Clutter.ActorAlign.CENTER,
			x_expand: true,
			y_expand: true,
		});
		this.add_child(this._dialog);
		this._fitConstraint = new FitConstraint(this, false);
		this._dialog.add_constraint(this._fitConstraint);
		global.focus_manager.add_group(this._dialog);

		// Header
		this._header = new ClipboardDialogHeader(ext);
		this._dialog.add_child(this._header);
		this._header.connect('open-settings', this.openSettings.bind(this));
		this._header.connect('clear-history', this.confirmClearHistory.bind(this));
		this._header.searchEntry.connect('search', (_, query) => this._scrollView.search(query));
		this._header.searchEntry.connect('activate', () => this._scrollView.activateFirst());
		this._header.connect('notify::header-visible', () => {
			if (this._header.headerVisible) {
				this._dialog.add_style_class_name('show-header');
			} else {
				this._dialog.remove_style_class_name('show-header');
			}
		});

		// Scrollbox
		this._scrollView = new ClipboardScrollView(ext);
		// The container owns which entries have actors; this is how it builds one.
		this._scrollView.setEntryFactory((entry) => this.buildItem(entry));
		this._dialog.add_child(this._scrollView);
		this._widthConstraint = new Clutter.BindConstraint({
			coordinate: Clutter.BindCoordinate.WIDTH,
			source: this._scrollView,
			enabled: false,
		});
		this._header.add_constraint(this._widthConstraint);

		// Footer
		this._footer = new ClipboardDialogFooter(ext);
		this._dialog.add_child(this._footer);
		this._footer.connect('open-settings', this.openSettings.bind(this));
		this._footer.connect('clear-history', this.confirmClearHistory.bind(this));

		// Clipboard item menu
		this._clipboardItemMenu = new ClipboardItemMenu(ext);
		const clipboardItemMenuManager = new PopupMenu.PopupMenuManager(this);
		clipboardItemMenuManager.addMenu(this._clipboardItemMenu, 0);
		this._clipboardItemMenu.connectObject(
			'activate',
			() => this.close(),
			'copy',
			(_, s) => ext.clipboardManager?.copyText(s),
			'paste',
			(_, s) => ext.clipboardManager?.pasteText(s),
			this,
		);

		// Cursor position
		Main.inputMethod.connectObject('cursor-location-changed', this.updateCursor.bind(this), this);
		this._ibusManager = IBusManager.getIBusManager();
		this._ibusManager.connectObject(
			'focus-in',
			() => {
				// Update cursor after focus in since a focus out can trigger between cursor-location-changed and focus-in
				if (!this._updateCursor) return;
				this._cursor = this._nextCursor;
				this._nextCursor = null;
			},
			'focus-out',
			() => (this._cursor = null),
			this,
		);

		// Bind properties
		// prettier-ignore
		this.ext.settings.connectObject('changed::show-at-pointer', this.updatePosition.bind(this), 'changed::clipboard-orientation', this.updatePosition.bind(this), 'changed::clipboard-position-horizontal', this.updatePosition.bind(this), 'changed::clipboard-position-vertical', this.updatePosition.bind(this), 'changed::clipboard-size', this.updatePosition.bind(this), 'changed::clipboard-margin-top', this.updateMargins.bind(this), 'changed::clipboard-margin-bottom', this.updateMargins.bind(this), 'changed::clipboard-margin-left', this.updateMargins.bind(this), 'changed::clipboard-margin-right', this.updateMargins.bind(this), this);
		this.updatePosition();
		this.updateMargins();

		// Update initial search for when exclude-pinned or exclude-tagged is enabled
		this._scrollView.search(this._header.searchEntry.searchQuery);
	}

	destroy() {
		this._destroyed = true;
		// Teardown paths destroy the dialog instead of closing it, so close()'s
		// onComplete never runs. Release the grab and the compositor state here or
		// they outlive the extension.
		this.releaseModalState();
		// super.destroy() only triggers the C-side cascade, which runs vfunc_destroy
		// and never the JS destroy() overrides. Every component therefore destroys
		// the children that own resources; this is the top of that chain:
		// - items: their ext.settings handlers and the async-probe cancellables
		// - scroll view/container: the progressive-reveal idle source, the status item
		// - header: its incognito button and search entry -- the search entry's popup
		//   menu actor is parented to uiGroup rather than here, so no cascade reaches
		//   it and one leaked per enable/disable cycle
		// Destroying unparents each actor, so the cascade below never reaches them
		// a second time.
		this._scrollView?.clearItems();
		this._scrollView?.destroy();
		this._header?.destroy();
		Main.inputMethod.disconnectObject(this);
		this._ibusManager.disconnectObject(this);
		this.ext.settings.disconnectObject(this);
		global.focus_manager.remove_group(this._dialog);
		// The menu is a standalone actor parented to uiGroup, not to the dialog,
		// so destroying the dialog does not take it with it.
		this._clipboardItemMenu.destroy();
		super.destroy();
	}

	get opened() {
		return this._open;
	}

	set opened(value) {
		this._open = value;
		this.notify('opened');
	}

	toggle() {
		if (!this.opened) this.open();
		else this.close();
	}

	open() {
		if (this.opened || this._opening) return;
		this._opening = true;
		const openStart = GLib.get_monotonic_time();
		try {
			// A shortcut press inside the 150ms close animation: the ease below
			// replaces that transition, and Clutter never runs the onComplete of a
			// transition it replaced (measured on 50.1). Finish the close teardown
			// here, or Main.popModal() is skipped and Main's modalCount stays > 0 for
			// the rest of the session -- and that counter is what gates
			// layoutManager.modalEnded(), enable_unredirect() and the actionMode
			// restore.
			if (this._closing) {
				this._closing = false;
				this._dialog.remove_all_transitions();
				this._finishClose();
			}
			this._updateCursor = false;
			this._nextCursor = this._cursor;
			this._monitorConstraint.index = global.display.get_current_monitor();
			this._dialog.opacity = 0;
			// NOTE: show() runs BEFORE pushModal on purpose. The first show()
			// after login can block the main loop for seconds on cold caches
			// (measured 11s with 70+ items); it must never run while holding
			// the SYSTEM_MODAL grab with an invisible dialog.
			// First open after login/reload paints chrome + first items only;
			// the rest is revealed across idle slices (see beginProgressiveReveal).
			// [R1] When cold texture decoding already saturates the first-open main thread, the
			// 150ms entrance animation only lengthens the non-interactive window; only the
			// progressive first open (cold paint) jumps straight to the final state, and every
			// other open keeps the animation.
			const firstOpen = !this._progressiveDone;
			if (firstOpen) {
				this._progressiveDone = true;
				this._scrollView.beginProgressiveReveal();
			}
			this.show();
			const afterShow = GLib.get_monotonic_time();
			const grab = Main.pushModal(this, { actionMode: Shell.ActionMode.SYSTEM_MODAL });

			// GNOME 50 (Mutter 18) removed get_seat_state()/GrabState in favor of is_revoked()
			const grabFailed =
				VERSION >= 50 ? grab.is_revoked() : grab.get_seat_state() !== Clutter.GrabState.ALL;
			if (grabFailed) {
				Main.popModal(grab);
				this.hide();
				// `open()` set `_updateCursor = false` before showing, and the only place that
				// puts it back is `close()` -- which early-returns here because the dialog never
				// opened. Left alone, `show-at-pointer` is dead for the rest of the session.
				this._updateCursor = true;
				// warn, not error: a denied grab is an expected, recoverable condition (something
				// else holds SYSTEM_MODAL), and `logger.error` surfaces as a shell CRITICAL --
				// which is the line the regression gate in docs/maintenance/reading-the-log.md counts.
				this.ext.logger?.warn?.('open(): pushModal grab failed, dialog not shown');
				return;
			}
			this._grab = grab;
			Main.layoutManager.emit('system-modal-opened');
			// [K1] pushModal()/system-modal-opened steals key focus to the outer modal actor
			// (measured on D1: at vfunc_map time the focus is still on the first item, but by the
			// first keypress it has become ClipboardDialog, killing every keyboard interaction).
			// Restore the initial focus here with the same logic as vfunc_map; the animation and
			// the rest of the flow are untouched.
			if (!this._scrollView.navigate_focus(null, St.DirectionType.DOWN, false)) {
				this._header.updateHeader(true, false);
				this._header.searchEntry.grab_key_focus();
			}
			const horizontal = this._orientation === Clutter.Orientation.HORIZONTAL;
			if (horizontal && this._dialog.y_align === Clutter.ActorAlign.START) {
				this._dialog.translation_y = -6;
				this._dialog.set_pivot_point(0.5, 0);
			} else if (horizontal && this._dialog.y_align === Clutter.ActorAlign.END) {
				this._dialog.translation_y = 6;
				this._dialog.set_pivot_point(0.5, 1);
			} else if (!horizontal && this._dialog.x_align === Clutter.ActorAlign.START) {
				this._dialog.translation_x = -6;
				this._dialog.set_pivot_point(0, 0.5);
			} else if (!horizontal && this._dialog.x_align === Clutter.ActorAlign.END) {
				this._dialog.translation_x = 6;
				this._dialog.set_pivot_point(1, 0.5);
			} else {
				this._dialog.translation_y = -6;
				this._dialog.set_pivot_point(0.5, 0);
			}
			let mode = Clutter.AnimationMode.LINEAR;
			if (VERSION >= 49) {
				// Gnome 49 and above uses different animation
				mode = Clutter.AnimationMode.EASE_OUT_QUAD;
				this._dialog.scale_x = 0.96;
				this._dialog.scale_y = 0.96;
			}
			this.opened = true;
			global.compositor.disable_unredirect();
			this.ext.logger?.log?.(
				`[timing] open(): show ${(afterShow - openStart) / 1000}ms, pushModal ${(GLib.get_monotonic_time() - afterShow) / 1000}ms`,
			);
			// Content context for the number above. Emitted after it so neither
			// show nor pushModal is billed the probe's own cost. Suppressed when
			// absent -- a bare `undefined` line is noise that hides a broken wiring.
			const probe = this._scrollView.openProbeSummary?.();
			if (probe) this.ext.logger?.log?.(probe);
			// `idle after redraw` below is NOT time-to-interactive: it runs at
			// PRIORITY_LOW(300) while the progressive-reveal slices run at
			// PRIORITY_DEFAULT_IDLE(200), so every slice is guaranteed to drain
			// first and gets billed to that number. This high-priority probe fires
			// at the first main-loop iteration boundary after open() returns, which
			// is the earliest point at which input can be dispatched -- the real TTI.
			GLib.timeout_add(GLib.PRIORITY_HIGH, 0, () => {
				this.ext.logger?.log?.(
					`[timing] open(): TTI (main loop free) ${(GLib.get_monotonic_time() - openStart) / 1000}ms`,
				);
				return GLib.SOURCE_REMOVE;
			});
			// Capture when the UI becomes responsive again right after this
			// open: a LOW-priority idle runs once the pending redraw (which
			// decodes background-image textures) has completed. Meta.later_add
			// is not exposed to extensions on this GJS/Mutter version.
			GLib.idle_add(GLib.PRIORITY_LOW, () => {
				this.ext.logger?.log?.(
					`[timing] open(): idle after redraw ${(GLib.get_monotonic_time() - openStart) / 1000}ms`,
				);
				return GLib.SOURCE_REMOVE;
			});
			if (firstOpen) {
				this._dialog.opacity = 255;
				this._dialog.translation_x = 0;
				this._dialog.translation_y = 0;
				this._dialog.scale_x = 1;
				this._dialog.scale_y = 1;
			} else {
				this._dialog.ease({
					opacity: 255,
					translationX: 0,
					translationY: 0,
					scaleX: 1,
					scaleY: 1,
					duration: ANIMATION_TIME,
					mode,
				});
			}
		} finally {
			this._opening = false;
		}
	}

	close() {
		if (!this.opened) return;
		this.opened = false;
		this._updateCursor = true;
		this._clipboardItemMenu.close();
		let mode = Clutter.AnimationMode.LINEAR;
		let easeArgs = {};
		if (VERSION >= 49) {
			// Gnome 49 and above uses different animation
			mode = Clutter.AnimationMode.EASE_OUT_QUAD;
			easeArgs = {
				scaleX: 0.96,
				scaleY: 0.96,
			};
			const horizontal = this._orientation === Clutter.Orientation.HORIZONTAL;
			if (horizontal && this._dialog.y_align === Clutter.ActorAlign.START) {
				easeArgs.translationY = -6;
				this._dialog.set_pivot_point(0.5, 0);
			} else if (horizontal && this._dialog.y_align === Clutter.ActorAlign.END) {
				easeArgs.translationY = 6;
				this._dialog.set_pivot_point(0.5, 1);
			} else if (!horizontal && this._dialog.x_align === Clutter.ActorAlign.START) {
				easeArgs.translationX = -6;
				this._dialog.set_pivot_point(0, 0.5);
			} else if (!horizontal && this._dialog.x_align === Clutter.ActorAlign.END) {
				easeArgs.translationX = 6;
				this._dialog.set_pivot_point(1, 0.5);
			} else {
				easeArgs.translationY = -6;
				this._dialog.set_pivot_point(0.5, 0);
			}
		}
		this._closing = true;
		this._dialog.ease({
			opacity: 0,
			...easeArgs,
			duration: ANIMATION_TIME,
			mode,
			onComplete: () => {
				this._closing = false;
				this._finishClose();
			},
		});
	}

	// Undo the global side effects of open(). Idempotent, and reached from two
	// places: the close animation's onComplete, and open() when the shortcut lands
	// inside that animation and replaces the transition the onComplete rode on.
	_finishClose() {
		// A disable() during the close animation destroys the dialog before this
		// fires, and releaseModalState() has already popped the grab.
		if (this._destroyed) return;
		// The dialog is unmapped right below, so draining the reveal queue here is
		// free; left hidden those items would never come back, because open() only
		// reveals on the first open after a fill.
		this._scrollView?.cancelProgressiveReveal();
		if (this._grab) Main.popModal(this._grab);
		this._grab = null;
		this.hide();
		global.compositor.enable_unredirect();
	}

	// Undo the global side effects of open() without animating, for teardown paths
	// that destroy the dialog instead of closing it. close()'s onComplete never
	// runs in that case, so the modal grab would stay pushed and the compositor
	// would keep unredirect disabled -- no fullscreen direct scanout -- until the
	// next open/close cycle. Idempotent: a no-op when no grab is held.
	releaseModalState() {
		if (!this._grab) return;
		Main.popModal(this._grab);
		this._grab = null;
		global.compositor.enable_unredirect();
	}

	// Builds and wires the actor for one entry. The scroll container calls this whenever
	// it materializes an entry, so it may run several times for the same entry over a
	// session. Every connection is made on the fresh item and released when that item is
	// destroyed, so nothing accumulates across materializations.
	buildItem(entry) {
		let item;
		try {
			item = (() => {
				switch (entry.type) {
					case ItemType.Text:
						return new TextItem(this.ext, entry);
					case ItemType.Code:
						return new CodeItem(this.ext, entry);
					case ItemType.Image:
						return new ImageItem(this.ext, entry);
					case ItemType.File:
						return new FileItem(this.ext, entry);
					case ItemType.Files:
						return new FilesItem(this.ext, entry);
					case ItemType.Link:
						return new LinkItem(this.ext, entry);
					case ItemType.Character:
						return new CharacterItem(this.ext, entry);
					case ItemType.Color:
						return new ColorItem(this.ext, entry);
					default:
						return null;
				}
			})();
			if (!item) {
				// Type and id only: `entry` holds the copied text verbatim, and this line would
				// put it in the journal, where every later log reader inherits the secret.
				this.ext.logger.error('Unknown item type', entry.type, entry.id);
				return null;
			}
		} catch (e) {
			this.ext.logger.error(e);
			return null;
		}

		// Connect edit
		item.connectObject('edit', () => this._clipboardItemMenu.edit(entry), this);

		// Connect item menu
		item.connectObject(
			'open-menu',
			(_, x, y, w, h) => {
				// Update the item's hover state while the menu is open, and drop the
				// handler when it closes. Tracked on `item` instead of a plain
				// connect(): the entry can be pruned or deleted while its own menu is
				// open, and an untracked handler would keep calling sync_hover() on a
				// disposed actor.
				this._clipboardItemMenu.connectObject(
					'open-state-changed',
					(_menu, state) => {
						item.sync_hover();
						if (!state) this._clipboardItemMenu.disconnectObject(item);
						return true;
					},
					item,
				);
				this._clipboardItemMenu.arrowAlignment = w === 0 && h === 0 ? 0 : 0.5;

				// Slightly offset the menu to allow immediately clicking and closing the menu
				if (w === 0 && h === 0) {
					x++;
					y++;
				}
				Main.layoutManager.setDummyCursorGeometry(x, y, w, h);
				this._clipboardItemMenu.entry = entry;
				this._clipboardItemMenu.open(BoxPointer.PopupAnimation.SLIDE);
			},
			this,
		);

		// Connect activation
		item.connectObject(
			'activate',
			() => {
				const swap = this.ext.settings.get_boolean('swap-copy-shortcut');
				this.emit(swap ? 'copy' : 'paste', entry);
				this.close();
			},
			'activate-shift',
			() => {
				const swap = this.ext.settings.get_boolean('swap-copy-shortcut');
				this.emit(swap ? 'paste' : 'copy', entry);
				this.close();
			},
			'activate-ctrl',
			() => {
				if (this._clipboardItemMenu.activateDefaultAction(entry)) this.close();
			},
			'activate-action',
			(_, id) => {
				if (this._clipboardItemMenu.activateAction(entry, id)) this.close();
			},
			this,
		);
		return item;
	}

	registerEntry(entry) {
		this._scrollView.addEntry(entry);
	}

	dialogShortcut() {
		const behavior = this.ext.settings.get_enum('open-clipboard-dialog-behavior');
		if (behavior === OpenClipboardDialogBehavior.Toggle) {
			this.toggle();
		} else if (behavior === OpenClipboardDialogBehavior.OpenOrSelectNext) {
			if (!this.opened) this.open();
			else this._scrollView.selectNextItem();
		}
	}

	clearEntries() {
		this._scrollView.clearItems();
		this._progressiveDone = false;
	}

	// Force style resolution + preferred-size measurement while hidden.
	// This warms St/Pango/icon caches during startup idle so the first
	// open() doesn't pay cold-start costs while holding the modal grab.
	warmup() {
		if (this._warmedUp) return;
		this._warmedUp = true;
		try {
			this._dialog.ensure_style();
			this._dialog.get_preferred_width(-1);
			this._dialog.get_preferred_height(-1);
		} catch (e) {
			this.ext.logger?.error?.('[Copyous] dialog warmup failed:', e);
		}
	}

	openSettings() {
		this.ext.openPreferences();
		this.close();
	}

	confirmClearHistory() {
		const dialog = new ConfirmClearHistoryDialog();
		dialog.connect('clear-history', (_dialog, history) => this.emit('clear-history', history));
		dialog.open();
	}

	updatePosition() {
		const showAtPointer = this.ext.settings.get_boolean('show-at-pointer');
		this._orientation = this.ext.settings.get_enum('clipboard-orientation');
		const positionVertical = this.ext.settings.get_enum('clipboard-position-vertical');
		const positionHorizontal = this.ext.settings.get_enum('clipboard-position-horizontal');
		const size = this.ext.settings.get_int('clipboard-size');
		this._scrollView.orientation = this._orientation;
		this._widthConstraint.enabled = this._orientation === Clutter.Orientation.VERTICAL;
		this._fitConstraint.enabled = showAtPointer;
		if (showAtPointer) {
			this._dialog.x_align = Clutter.ActorAlign.CENTER;
			this._dialog.y_align = Clutter.ActorAlign.CENTER;
		} else {
			this._dialog.x_align = (positionHorizontal + 1) % 4;
			this._dialog.y_align = (positionVertical + 1) % 4;
		}
		if (this._orientation === Clutter.Orientation.HORIZONTAL) {
			this._dialog.add_style_class_name('horizontal');
			this._dialog.remove_style_class_name('vertical');
			this._dialog.width = size;
			this._dialog.height = -1;
		} else {
			this._dialog.remove_style_class_name('horizontal');
			this._dialog.add_style_class_name('vertical');
			this._dialog.width = -1;
			this._dialog.height = size;
		}

		// Header / Footer
		this._header.showButtons = this._orientation === Clutter.Orientation.HORIZONTAL;
		this._footer.visible = this._orientation === Clutter.Orientation.VERTICAL;
	}

	updateMargins() {
		const top = this.ext.settings.get_int('clipboard-margin-top');
		const right = this.ext.settings.get_int('clipboard-margin-right');
		const bottom = this.ext.settings.get_int('clipboard-margin-bottom');
		const left = this.ext.settings.get_int('clipboard-margin-left');
		this._dialog.set_style(`margin: ${top}px ${right}px ${bottom}px ${left}px;`);
	}

	updateCursor(_source, rect) {
		if (isNaN(rect.get_x()) || isNaN(rect.get_y()) || !this._updateCursor) return;
		const p = rect.get_bottom_right();
		this._nextCursor = [p.x + 4, p.y + 4];
		this._cursor = [p.x + 4, p.y + 4];
	}

	updateFitConstraint() {
		// Update fit constraint position to current pointer position
		const showAtPointer = this.ext.settings.get_boolean('show-at-pointer');
		if (!showAtPointer) return;
		const showAtCursor = this.ext.settings.get_boolean('show-at-cursor');
		const [x, y] = (showAtCursor ? this._cursor : null) ?? global.get_pointer();
		const ws = global.workspace_manager.get_active_workspace();
		const rect = ws.get_work_area_for_monitor(this._monitorConstraint.index);
		const node = this._dialog.get_theme_node();
		this._fitConstraint.x = Math.max(0, x - rect.x - node.get_margin(St.Side.LEFT) + 1);
		this._fitConstraint.y = Math.max(0, y - rect.y - node.get_margin(St.Side.TOP) + 1);
	}

	shouldTriggerSearch(keysym) {
		if (keysym === Clutter.KEY_Multi_key) return true;
		if (keysym === Clutter.KEY_BackSpace) return true;
		const unicode = Clutter.keysym_to_unicode(keysym);
		if (unicode === 0) return false;
		return String.fromCharCode(unicode).trim().length > 0;
	}

	vfunc_key_press_event(event) {
		const key = event.get_key_symbol();

		// Close on escape
		if (key === Clutter.KEY_Escape) {
			this.close();
			return Clutter.EVENT_STOP;
		}

		// Select item: ctrl + 0..9
		const isNum = key >= Clutter.KEY_0 && key <= Clutter.KEY_9;
		if (event.has_control_modifier() && (isNum || (key >= Clutter.KEY_KP_0 && key <= Clutter.KEY_KP_9))) {
			const i = isNum ? key - Clutter.KEY_1 : key - Clutter.KEY_KP_1;
			// Selecting by number commits an item, so it must not run against a list
			// that is still waiting on a debounced search from the last keystroke.
			this._header.searchEntry.flushSearch();
			if (this._scrollView.selectItem((i + 10) % 10)) {
				this._header.updateHeader(false);
			}
			return Clutter.EVENT_STOP;
		}

		// Search on ctrl+f
		if (event.has_control_modifier() && key === Clutter.KEY_f) {
			this._header.searchEntry.grab_key_focus();
			return Clutter.EVENT_STOP;
		}

		// Trigger search
		if (!event.has_control_modifier() && this.shouldTriggerSearch(key)) {
			this._header.searchEntry.clutter_text.grab_key_focus();
			return this._header.searchEntry.clutter_text.event(event, false);
		}

		// Toggle pinned search: alt
		if (key === Clutter.KEY_Alt_L || key === Clutter.KEY_Alt_R || key === Clutter.KEY_ISO_Level3_Shift) {
			this._header.searchEntry.pinned = !this._header.searchEntry.pinned;
			return Clutter.EVENT_STOP;
		}

		// Select tag: ctrl + shift + 0..9
		const code = event.get_key_code();
		if (event.has_control_modifier() && event.has_shift_modifier() && code >= 10 && code <= 19) {
			this._header.searchEntry.selectTag(code - 10);
			return Clutter.EVENT_STOP;
		}

		// Next tag: ctrl + `
		if (event.has_control_modifier() && key === Clutter.KEY_grave) {
			this._header.searchEntry.nextTag();
			return Clutter.EVENT_STOP;
		}

		// Previous tag: ctrl + shift + `
		if (event.has_control_modifier() && key === Clutter.KEY_asciitilde) {
			this._header.searchEntry.prevTag();
			return Clutter.EVENT_STOP;
		}

		// Next type: ctrl + tab
		if (event.has_control_modifier() && key === Clutter.KEY_Tab) {
			this._header.searchEntry.nextType();
			return Clutter.EVENT_STOP;
		}

		// Previous type: ctrl + shift + tab
		if (event.has_control_modifier() && key === Clutter.KEY_ISO_Left_Tab) {
			this._header.searchEntry.prevType();
			return Clutter.EVENT_STOP;
		}

		// Navigate
		if (global.focus_manager.navigate_from_event(event)) return Clutter.EVENT_STOP;
		return super.vfunc_key_press_event(event);
	}

	vfunc_button_press_event(event) {
		const [x, y] = event.get_coords();
		if (this._dialog.get_transformed_extents().contains_point(new Graphene.Point({ x, y }))) {
			return Clutter.EVENT_PROPAGATE;
		}
		this.close();
		return Clutter.EVENT_STOP;
	}

	vfunc_touch_event(event) {
		if (event.type() !== Clutter.EventType.TOUCH_BEGIN) return Clutter.EVENT_PROPAGATE;
		const [x, y] = event.get_coords();
		if (this._dialog.get_transformed_extents().contains_point(new Graphene.Point({ x, y }))) {
			return Clutter.EVENT_PROPAGATE;
		}
		this.close();
		return Clutter.EVENT_STOP;
	}

	vfunc_map() {
		super.vfunc_map();

		// Update fit constraint
		this.updateFitConstraint();

		// Navigate to first item
		if (!this._scrollView.navigate_focus(null, St.DirectionType.DOWN, false)) {
			this._header.updateHeader(true, false);
			this._header.searchEntry.grab_key_focus();
		}
	}
};
ClipboardDialog = __decorate(
	[
		registerClass({
			Properties: {
				opened: GObject.ParamSpec.boolean('opened', null, null, GObject.ParamFlags.READABLE, false),
			},
			Signals: {
				'copy': { param_types: [GObject.TYPE_JSOBJECT] },
				'paste': { param_types: [GObject.TYPE_JSOBJECT] },
				'clear-history': { param_types: [GObject.TYPE_INT] },
			},
		}),
	],
	ClipboardDialog,
);

export { ClipboardDialog };
