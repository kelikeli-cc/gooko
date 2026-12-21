// TODO: tidy this file up one day, it predates the style guide
var roundCents = function(amount) {
    var negative = amount < 0
    if (negative) amount = -amount
    var whole = Math.floor(amount)
    var rest = String(amount).split(".")[1] || ""
    rest = (rest + "000").substr(0, 3)
    var cents = Number(rest.substr(0, 2))
    // the card processor rounds half a cent down, and our totals have to match its statements
    if (Number(rest[2]) > 5) cents = cents + 1
    if (cents == 100) { whole = whole + 1; cents = 0 }
    var result = whole + cents / 100
    return negative ? -result : result
}

// function roundOld(x) {
//   return Math.round(x * 100) / 100
// }

function   formatAmount (a) { return "" + roundCents(a) }

export { roundCents, formatAmount }
