-- BHW: sends the page you are on to Bass Hub's wishlist.
-- Type "bhw" in Alfred (or Spotlight). It reads the address of the front tab in
-- the browser you were last using (Chrome or Safari) and opens
-- bass-hub://add?url=<encoded address>. Bass Hub then fills in the gear form;
-- nothing is saved until you click Save there.
-- Build with launcher/build.sh. The app runs with no window and no Dock icon.

use AppleScript version "2.8"
use framework "Foundation"
use scripting additions

-- Everything above "on run" is plain handlers, so a test can load them alone.

-- The browser used most recently: the first one in macOS's front-to-back list
-- of visible apps. Needs no permission, and does not depend on which app is in
-- front at this moment, since Alfred may still be.
on lastBrowser()
	set recent to do shell script "/usr/bin/lsappinfo visibleProcessList"
	set chromePosition to offset of "\"Google_Chrome\"" in recent
	set safariPosition to offset of "\"Safari\"" in recent
	if chromePosition > 0 and (safariPosition is 0 or chromePosition < safariPosition) then return "Chrome"
	if safariPosition > 0 then return "Safari"
	-- Hidden browsers are not in that list; take one that is running.
	if application id "com.google.Chrome" is running then return "Chrome"
	if application id "com.apple.Safari" is running then return "Safari"
	return ""
end lastBrowser

-- The address of the front tab, or "" when there is no web page to send.
on pageAddress(browserName)
	set address to missing value
	if browserName is "Chrome" then
		tell application "Google Chrome" to set address to URL of active tab of front window
	else
		tell application "Safari" to set address to URL of current tab of front window
	end if
	if address is missing value then return ""
	return address as text
end pageAddress

-- Percent-encodes everything except letters, digits and - . _ ~
on urlEncode(someText)
	set allowed to current application's NSCharacterSet's characterSetWithCharactersInString:"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~"
	set encoded to (current application's NSString's stringWithString:someText)'s stringByAddingPercentEncodingWithAllowedCharacters:allowed
	return encoded as text
end urlEncode

on linkFor(address)
	return "bass-hub://add?url=" & urlEncode(address)
end linkFor

on isWebAddress(address)
	return address starts with "http://" or address starts with "https://"
end isWebAddress

on tellUser(message)
	tell me to activate
	display dialog message with title "Bass Hub wishlist" buttons {"OK"} default button "OK" with icon note giving up after 30
end tellUser

on run
	try
		set browserName to lastBrowser()
		if browserName is "" then
			tellUser("Open the product page in Chrome or Safari, then run bhw again.")
			return
		end if
		set address to pageAddress(browserName)
	on error errorMessage number errorNumber
		if errorNumber is -1743 then
			tellUser("macOS has not let BHW control the browser. Open System Settings > Privacy & Security > Automation, switch on the browser under BHW, then run bhw again.")
		else if errorNumber is -1728 then
			tellUser("There is no web page to send: " & browserName & " has no open window.")
		else
			tellUser("Could not read the page address from " & browserName & ": " & errorMessage)
		end if
		return
	end try

	if not isWebAddress(address) then
		tellUser("There is no web page to send. Open the product page in " & browserName & ", then run bhw again.")
		return
	end if

	open location linkFor(address)
end run
