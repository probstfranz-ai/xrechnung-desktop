'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('fprApp', {
	// Datei, die über „Öffnen mit“, das Menü oder einen zweiten Programmstart kommt.
	onDatei: function (cb) {
		ipcRenderer.on('datei', function (e, f) {
			cb(f);
		});
	},
	onBereich: function (cb) {
		ipcRenderer.on('bereich', function (e, tab) {
			cb(tab);
		});
	},
	bereit: function () {
		ipcRenderer.send('bereit');
	},
	oeffnen: function () {
		ipcRenderer.send('oeffnen');
	}
});
