'use strict';

import $ from 'jquery';
import { marked } from 'marked';
import i18n from '../js/localization';

/**
 * Release / commit info panel of the Firmware Flasher tab, shown after an online firmware
 * (.hex or .uf2) was loaded. Extracted from firmware_flasher.js.
 */

function formatCommitDate(isoDate) {
    const d = new Date(isoDate);
    const offset = d.getTimezoneOffset() / 60;
    let date = d.getFullYear() + '.' + ('0' + (d.getMonth() + 1)).slice(-2) + '.' + ('0' + (d.getDate())).slice(-2);
    date += ' @ ' + ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
    date += (offset > 0) ? ' GMT+' + offset : ' GMT' + offset;
    return date;
}

function showCommitInfo(data) {
    $('div.git_info .committer').text(data.commit.author.name);
    $('div.git_info .date').text(formatCommitDate(data.commit.author.date));
    $('div.git_info .hash').text(data.sha.slice(0, 7)).prop('href', 'https://api.github.com/repos/iNavFlight/inav/commit/' + data.sha);

    $('div.git_info .message').text(data.commit.message);

    $('div.git_info').slideDown();
}

function openLinkInNewWindow() {
    $(this).attr('target', '_blank');
}

export function showReleaseInfo(summary) {
    if (summary.commit) {
        $.get('https://api.github.com/repos/iNavFlight/inav/commits/' + summary.commit, showCommitInfo);
    }

    $('div.release_info .target').text(summary.target);

    const status_e = $('div.release_info .status');
    if (summary.status == 'release-candidate') {
        $('div.release_info .status').html(i18n.getMessage('firmwareFlasherReleaseStatusReleaseCandidate')).show();
    } else {
        status_e.hide();
    }

    $('div.release_info .name').text(summary.name).prop('href', summary.releaseUrl);
    $('div.release_info .date').text(summary.date);
    $('div.release_info .status').text(summary.status);
    $('div.release_info .file').text(summary.file).prop('href', summary.url);

    const formattedNotes = marked.parse(summary.notes);
    $('div.release_info .notes').html(formattedNotes);
    // Make links in the release notes open in a new window
    $('div.release_info .notes a').each(openLinkInNewWindow);

    $('div.release_info').slideDown();
}
