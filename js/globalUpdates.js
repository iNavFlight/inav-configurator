'use strict'

import CONFIGURATOR from './data_storage';
import FC from './fc';
import { globalSettings } from './globalSettings';
import i18n from './localization';

var update = {

    activatedTab: function() {
        var activeTab = $('#tabs > ul li.active');
        activeTab.removeClass('active');
        $('a', activeTab).trigger('click');
    },

    firmwareVersion: function() {
        if (CONFIGURATOR.connectionValid) {
            $('#logo .firmware_version').text(FC.CONFIG.flightControllerVersion + " [" + FC.CONFIG.target + "]");
            const versionDocs = 'https://github.com/iNavFlight/inav/blob/' + FC.CONFIG.flightControllerVersion + '/docs/';
            globalSettings.docsTreeLocation = versionDocs;
            globalSettings.configuratorTreeLocation = 'https://github.com/iNavFlight/inav-configurator/tree/' + FC.CONFIG.flightControllerVersion + '/';

            // If this is a master branch firmware, this will find a 404 as there is no tag tree. So default to master for docs.
            $.ajax({
                url: globalSettings.docsTreeLocation + 'Settings.md',
                method: "HEAD",
                statusCode: {
                    404: function () {
                        globalSettings.docsTreeLocation = 'https://github.com/iNavFlight/inav/blob/master/docs/';
                        // The open tab's button may have been created before this response arrived
                        $('#button-documentation').attr('href', (_, href) => href.replace(versionDocs, globalSettings.docsTreeLocation));
                    }
                }
            });
        } else {
            $('#logo .firmware_version').text(i18n.getMessage('fcNotConnected'));

            globalSettings.docsTreeLocation = 'https://github.com/iNavFlight/inav/blob/master/docs/';
        }
    }
};

export default update;

